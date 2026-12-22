# Architecture

This page explains how the package signs requests, derives permissions, changes a running function, and decides what to do when Alibaba Cloud gives no clear answer. [services.md](./services.md) lists every resource, binding and permission. [gates.md](./gates.md) says how all of this is checked.

## Layers

```text
your stack            Aliyun.OSS.Bucket(...), Aliyun.FC.Function(...)
providers             read, diff, reconcile, delete for each resource       src/<Service>/
lifecycle rules       replacement, regions, ownership, polling              src/Lifecycle.ts
bindings              one permission and one typed call for each operation  src/AliyunBindings.ts, *Http.ts
client                hosts, versions, retries, errors, response schemas    src/Protocol/client.ts
signers               ACS3, OSS4, MNS, LOG                                  src/Protocol/
```

A stack, its providers and the deployed code use the same client. The package has two runtime dependencies, `fast-xml-parser` and `zod`, and no Alibaba Cloud SDK.

## Signers

Alibaba Cloud has four ways to sign the requests this package sends. Each signer is a pure function from a request to headers, with the date and the nonce as arguments. The tests hold OSS4 to the signatures published with the official Go SDK, and the other three to vectors from an independent Python implementation.

| Signer | Services | Signature | Particular |
| --- | --- | --- | --- |
| `signAcs3Request` | Every OpenAPI: RAM, STS, VPC, ECS, RDS, KVStore, FC, DNS, KMS, CR and CAS | `ACS3-HMAC-SHA256` | A canonical request with the digest of the body. FC sends REST, the others send forms |
| `signOss4Request`, `presignOss4Url` | OSS | `OSS4-HMAC-SHA256` | A signing key for one day, region and service. Presigned URLs live for up to seven days |
| `signMnsRequest` | Message Service | `MNS`, HMAC-SHA1 | Bodies are XML. The query is signed as it is sent |
| `signSlsRequest` | Log Service | `LOG`, HMAC-SHA1 | Signs the MD5 of the body and its size before compression |

`SLS.PutLogs` writes a `LogGroup` as protocol buffers and compresses it to one LZ4 block. Both encoders are part of the package ([lz4.ts](../src/Protocol/lz4.ts), [logGroup.ts](../src/SLS/logGroup.ts)), so a function that writes logs needs no native module.

Sessions of STS work with every signer. A client resolves its credentials on demand, and a deployed function takes them from the current invocation.

## Least privilege from bindings

A binding is a pair. `OSS.GetObject` is the contract, and `OSS.GetObjectHttp` is the layer that carries it out. The layer states its grant as a plain literal next to the request that needs it.

```ts
import * as Aliyun from "alchemy-aliyun";
import { Effect } from "effect";

export const resources = Effect.gen(function* () {
  const uploads = yield* Aliyun.OSS.Bucket("Uploads", {});
  yield* Aliyun.FC.Function(
    "Reader",
    Effect.gen(function* () {
      yield* Aliyun.OSS.GetObject(uploads);
      return {
        runtime: "nodejs22" as const,
        handler: "index.handler",
        code: { ossBucketName: "my-code", ossObjectName: "reader.zip" },
      };
    }).pipe(Effect.provide(Aliyun.OSS.GetObjectHttp)),
  );
});
```

`yield* Aliyun.OSS.GetObject(uploads)` does two things:

1. **While you deploy,** it attaches a statement to the function: `oss:GetObject` on `acs:oss:*:*:<bucket>/*`. The provider sorts the statements of all bindings, merges those on the same resources, and writes them as one policy on the function's role. The role trusts `fc.aliyuncs.com` and nothing else.
2. **While the function runs,** the same line returns a typed call. It signs with the session of the role, so nothing outside the statement works.

Three rules keep a grant small:

- A binding names the one resource it is bound to. With a resource of the stack, the region and the account are in the name too.
- An option that widens a grant, such as `versioned`, is off unless its value is exactly `true`.
- A binding of a secret with a key of its own also gets the permission it needs on exactly that key.

`OSS.BucketEventSource` applies the same idea to the other direction. It creates a role that only `oss.aliyuncs.com` may assume, with `fc:InvokeFunction` on the one function.

## Two policies while a function changes

A function whose bindings change needs a new policy and new code at the same moment. RAM and Function Compute have no common transaction, so a single policy would leave a gap: either the old code loses a permission too early, or the new code gets one too late. The provider keeps two policies for that time:

1. **Check.** It writes the new policy document locally and stops if RAM would refuse it. Nothing has changed yet.
2. **Stage.** It creates the new policy under a name of its own and attaches it to the role, next to the old one. The old policy never changes.
3. **Switch.** It updates the function and waits until Function Compute reports it as active.
4. **Clean up.** It detaches and deletes the old policy.

What happens after a failure depends on what is known:

| Outcome of the update | What the provider does |
| --- | --- |
| Function Compute refuses it | Takes back the new policy, and the role if it is new. The function is as it was |
| No clear answer, and the function provably still runs with its earlier role, which is another one | Takes back the new policy in the same way |
| No clear answer otherwise | Keeps both policies and logs a warning. The next deployment settles it |

So a failure never leaves a running function without a permission it had. In the last case it has more than it needs until the next deployment.

## Life of a resource

Every provider reads the live resource before it writes, so running a deployment twice changes nothing the second time.

- **Finding a resource without its ID.** A create request can succeed and its answer get lost. Resources with an ID that Alibaba Cloud chooses carry a tag or a name that Alchemy generated, and a `ClientToken` where the API takes one. The next deployment finds the resource by it and does not create a second one. Lists are read to the last page, and a page token that repeats is an error.
- **Ownership.** A resource with your name that the state does not know is refused. With `--adopt` or `adoptId` it is taken over, after a check of everything that cannot change later. If a check fails, nothing is recorded, so the stack is not stuck. The change can come minutes after the plan, so the provider looks again before it writes. What appeared since then is refused too, unless its tag or generated name proves that it is this resource, or it is exactly what you approved. Destroying a stack never deletes what the stack does not own. A `BucketEventSource` for example leaves a trigger of the same name alone if it has another ID or is for another bucket, also when both use the same role.
- **Deletion.** `deletionProtection`, `forceDestroy`, `forceDelete` and `forceUpgrade` only react to the values `true` and `false` themselves. The text `"true"` from an environment variable opens nothing.
- **Waiting.** Networks, databases and functions need time. The provider polls their status every three seconds and takes the next step when the status allows it. An address leaves its NAT gateway before the gateway goes, and new addresses arrive before old ones leave.

### Replacement and the region that counts

Some changes need a new resource. Alchemy creates the new one first by default, and deletes the old one at the end. Two resources with one name cannot exist at the same time, so a replacement that keeps its name has to delete first. `makingRoom` decides this, and it asks where the old resource is and what it is called:

- The region of the old resource comes from the state, because the region of your profile may have changed since. The region of the new one is its `region`, or that of the profile.
- If both are the same and the name stays, the old resource is deleted first.
- If the regions differ, names cannot collide. The new resource is created first.

A NAT gateway that keeps an address and a route table that keeps a switch follow the same rule, because the address and the switch can only be in one place.

## Errors, repeats and doubt

Every failure is one of seven classes, which you can tell apart by `_tag`: `AliyunNotFoundError`, `AliyunConflictError`, `AliyunThrottledError`, `AliyunTimeoutError`, `AliyunCredentialsError`, `AliyunValidationError` and `AliyunApiError`. Messages hold the operation, the status and the code. They leave out the text of the service, which can repeat a password from the request.

The most important field is `uncertain`. It is `true` if a request may have changed something although it failed:

| Answer | `uncertain` | Repeated |
| --- | --- | --- |
| A refusal, 4xx except 408 | No | Only if it was throttled |
| 5xx or 408 | Yes | 500, 502, 503 and 504, if the request is safe to repeat |
| Broken connection | Yes | If the request is safe to repeat |
| Success with a body that makes no sense | Yes | No |
| Timeout | Yes | No |

A request is safe to repeat if it only reads, if it is a `PUT` or `DELETE` in a REST API, or if it carries a token that makes the service recognize it. `MNS.ReceiveMessage` is not: it hides the messages it returns, so a repeat could hide more of them.

Two rules follow, and the tests hold every operation to them:

1. A request that is not safe to repeat is never sent again after an uncertain failure.
2. Doubt stays. If an attempt ended without a clear answer and a later one is refused, the error still says `uncertain`, because the first attempt may be the reason for the refusal.

Providers use the same field to decide whether they may undo a step. They undo only what they know did not take effect.

RAM needs a moment until every server knows a new role or policy. A request that fails for this reason is repeated for about 30 seconds. A permission that the deployer lacks fails at once, because RAM words that refusal differently.

## State

`Aliyun.state()` keeps the state in an OSS bucket. OSS documents a write that fails if the object exists (`x-oss-forbid-overwrite`), but no condition on the version of an object that is replaced or deleted. The store therefore creates a mutex object with the documented write, compares the `ETag` while it holds the mutex, and never breaks the mutex of another writer. Secrets are sealed with a key from `ALCHEMY_STATE_PASSPHRASE`. The [README](../README.md#encrypted-oss-state) covers setup and recovery.
