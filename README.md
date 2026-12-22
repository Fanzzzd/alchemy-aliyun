# alchemy-aliyun

Alibaba Cloud (Aliyun) provider for [Alchemy v2](https://github.com/alchemy-run/alchemy) and [Effect v4](https://effect.website).

Zero Alibaba Cloud SDK dependencies. Native `ACS3-HMAC-SHA256` and `OSS4-HMAC-SHA256` request signing built on Node `crypto`, Effect `HttpClient`, and Zod response decoding.

> **Status:** Targets `alchemy@2.0.0-beta.88` and `effect@~4.2.0` on Node.js `>= 22.13.0`. Protocol contracts are validated against Alibaba Cloud OpenAPI specifications, official SDK wire models, and a strict local mock Alibaba Cloud server running Alchemy's real planner, reconciler, drift scanner, and state codec. Live Alibaba Cloud account deployment has not been run in CI.

## Install

```bash
pnpm add alchemy-aliyun alchemy effect @effect/platform-node
```

`alchemy` and `effect` are peer dependencies so your stack shares a single Effect runtime and Alchemy provider registry (use `@effect/platform-bun` instead of `@effect/platform-node` when running on Bun).

## Quickstart

```ts
import * as Alchemy from "alchemy";
import * as Aliyun from "alchemy-aliyun";
import { Effect } from "effect";

export default Alchemy.Stack(
  "example",
  {
    providers: Aliyun.providers(),
    state: Aliyun.state({ autoBootstrap: true }),
  },
  Effect.gen(function* () {
    const bucket = yield* Aliyun.OSS.Bucket("Uploads", {
      region: "cn-hongkong",
    });

    return {
      bucket: bucket.bucketName,
      internalEndpoint: bucket.internalEndpoint,
      publicEndpoint: bucket.publicEndpoint,
    };
  }),
);
```

A deployed function gets access to a bucket through a [runtime binding](#runtime-bindings).

See [examples/basic/alchemy.run.ts](./examples/basic/alchemy.run.ts) and [examples/fullstack/](./examples/fullstack/README.md) ([alchemy.run.ts](./examples/fullstack/alchemy.run.ts)) for complete runnable stack definitions (VPC, VSwitch, SecurityGroup, OSS, RDS Serverless PostgreSQL, Function Compute 3.0 Web + Timer triggers, AliDNS, and HTTPS CustomDomain).

## Subpath exports

Import from the root namespace or individual service modules:

```ts
import * as Aliyun from "alchemy-aliyun";
import * as OSS from "alchemy-aliyun/OSS";
import * as RAM from "alchemy-aliyun/RAM";
import * as VPC from "alchemy-aliyun/VPC";
import * as RDS from "alchemy-aliyun/RDS";
import * as FC from "alchemy-aliyun/FC";
import * as DNS from "alchemy-aliyun/DNS";
import * as Arn from "alchemy-aliyun/Arn";
import * as AliyunBindings from "alchemy-aliyun/Bindings";
import * as Alchemist from "alchemy-aliyun/Alchemist";
import * as StateStore from "alchemy-aliyun/StateStore";
import * as Protocol from "alchemy-aliyun/Protocol";
```

## Authentication and configuration

Credentials resolve on demand, clients are cached per region, and unnamed resources receive deterministic Alchemy physical names.

| Environment variable | Purpose |
| --- | --- |
| `ALIBABA_CLOUD_ACCESS_KEY_ID`, `ALIBABA_CLOUD_ACCESS_KEY_SECRET` | RAM AccessKey credentials or temporary STS credentials |
| `ALIBABA_CLOUD_SECURITY_TOKEN` | Session token for temporary STS credentials |
| `ALIBABA_CLOUD_ACCOUNT_ID` | Optional; resolved via STS `GetCallerIdentity` on demand |
| `ALIBABA_CLOUD_REGION_ID` | Default region (`cn-hongkong` when omitted); individual resources can override `region` |
| `ALIBABA_CLOUD_ENDPOINT_OVERRIDE` | Loopback HTTP mock endpoint only (`localhost`, `127.0.0.1`, `[::1]`). Never use with live credentials |
| `ALCHEMY_STATE_PASSPHRASE` | Protects sealed secret data keys stored in OSS state; keep an off-stack backup |

For programmatic credentials, pass `Aliyun.providers(credentials)` or provide `Aliyun.AliyunEnvironment.layer(credentials)` to `Aliyun.resources`. Supply secrets as `Redacted.make(value)` or `Config.Redacted(...)` so Alchemy seals them before writing state.

## Resources

| API | Capabilities |
| --- | --- |
| `OSS.Bucket` | Private ACL, public access block, AES256 encryption, Standard/LRS defaults, ZRS/IA/Archive storage classes, CORS, lifecycle expiration rules, tags, virtual-hosted internal/public/S3-compatible endpoints, opt-in `forceDestroy` |
| `OSS.BucketObject`, `OSS.BucketPolicy` | One object from text or bytes, uploaded again only when its SHA-256 or settings change; the bucket's access policy, compared in canonical form so order does not count as a change |
| `RAM.Role`, `RAM.Policy`, `RAM.RolePolicyAttachment` | Roles from a trust document or `trustService`, custom policies that prune their oldest unused version at RAM's limit of five, attachments of custom and system policies |
| `RAM.User`, `RAM.AccessKey`, `RAM.UserPolicyAttachment` | Users and access keys for code outside Alibaba Cloud. The key secret is sealed in state |
| `RAM.Group`, `RAM.GroupPolicyAttachment`, `RAM.GroupMembership` | User groups, the policies all members get, and one user's membership. Other members stay untouched |
| `VPC.Vpc`, `VPC.VSwitch`, `VPC.SecurityGroup` | VPC networking and declarative ECS IPv4 ingress reconciliation (revokes undeclared IPv4 ingress rules before authorizing new rules; supports `adoptId`) |
| `RDS.ServerlessPostgres` | PostgreSQL 17.0 Serverless (`serverless_basic` / `serverless_standard`), 0.5 to 2+ RCU elastic scaling, `autoPause`, `switchForce`, split disk expansion and serverless spec updates, VPC-only endpoint, TLS (`ssl: { enabled: true, caType: "aliyun" }`), deletion protection, automatic owner account, database, and `DBOwner` privilege reconciliation |
| `FC.Function` | Node.js, custom runtime (`custom.debian12`), or container image; inline base64 ZIP, ZIP bytes, or OSS code object (`codeHash` drives local diffs; optional decimal `crc64Checksum` sent to FC); VPC attachment, RAM execution role by ARN (`role`) or resource (`ramRole`), a role of its own when a binding needs one, tags, and Redacted environment secrets |
| `FC.Alias`, `FC.AsyncInvokeConfig`, `FC.ConcurrencyConfig` | Aliases with weighted traffic, event age, retries and destinations of asynchronous invocations, reserved concurrency |
| `FC.Trigger`, `FC.CustomDomain` | HTTP and timer triggers, custom domain routes, HTTPS certificates, TLS minimum version, and WAF configuration |
| `DNS.Record`, `DNS.RecordSet`, `DNS.Adapter` | Global AliDNS (`alidns.aliyuncs.com`) record management, Alchemy `DNS.Adapter({ zone })` for aliases, alias sets, and DNS-01 TXT records, longest-suffix zone inference, and case/trailing-dot normalization |

## Runtime bindings

A binding gives a host the RAM permission for one operation on one resource, and gives its code a typed function for that operation. Yield it while you declare the host:

```ts
import * as Aliyun from "alchemy-aliyun";
import { Effect } from "effect";

const resources = Effect.gen(function* () {
  const uploads = yield* Aliyun.OSS.Bucket("Uploads", {});
  yield* Aliyun.FC.Function(
    "Thumbnails",
    Effect.gen(function* () {
      yield* Aliyun.OSS.GetObject(uploads);
      return {
        runtime: "nodejs22" as const,
        handler: "index.handler",
        code: { ossBucketName: "my-code", ossObjectName: "thumbnails.zip" },
        environmentVariables: { UPLOADS: uploads.bucketName },
      };
    }).pipe(Effect.provide(Aliyun.OSS.GetObjectHttp)),
  );
});
```

The function now runs as a RAM role that only Function Compute may assume. The role may call `oss:GetObject` on `acs:oss:*:*:<bucket>/*`, and nothing else. Inside the function, name the bucket and use the same binding:

```ts
import * as AliyunBindings from "alchemy-aliyun/Bindings";
import * as OSS from "alchemy-aliyun/OSS";
import { Effect } from "effect";

const read = Effect.fn(function* (key: string) {
  const getObject = yield* OSS.GetObject({ bucketName: process.env.UPLOADS ?? "" });
  const { body } = yield* getObject({ key });
  return body.byteLength;
});

export const handler = (event: Buffer, context: AliyunBindings.FcInvocationContext) =>
  read(event.toString()).pipe(
    Effect.provide(OSS.GetObjectHttp),
    Effect.provideService(AliyunBindings.FcInvocation, context),
    Effect.runPromise,
  );
```

| Binding | Grants | With `versioned: true` |
| --- | --- | --- |
| `OSS.GetObject`, `OSS.HeadObject` | `oss:GetObject` on the bucket's objects | `oss:GetObjectVersion` |
| `OSS.PutObject` | `oss:PutObject` on the bucket's objects | |
| `OSS.DeleteObject` | `oss:DeleteObject` on the bucket's objects | `oss:DeleteObjectVersion` |
| `OSS.DeleteObjects` | `oss:DeleteObject` on the bucket's objects | |
| `OSS.ListObjectsV2` | `oss:ListObjects` on the bucket | |
| `OSS.CopyObject(source, destination)` | `oss:GetObject` on the source's objects, `oss:PutObject` on the destination's objects | `oss:GetObjectVersion` on the source's objects |
| `OSS.PresignGetObject` | `oss:GetObject` on the bucket's objects | `oss:GetObjectVersion` |
| `OSS.PresignPutObject` | `oss:PutObject` on the bucket's objects | |
| `FC.InvokeFunction` | `fc:InvokeFunction` on that function | |

Two options widen a grant, and both are off unless you set them where you bind:

- **`versioned`** allows requests with a `versionId`. OSS checks a separate permission for them, and it reaches every version the bucket keeps.
- **`includeListObjects`** on `GetObject` and `HeadObject` adds `oss:ListObjects` on the bucket. OSS may answer a missing key with 403 to a caller that cannot list the bucket. With the option it fails with `AliyunNotFoundError`, and the host can list every key.

```ts
import * as OSS from "alchemy-aliyun/OSS";

export const readAnyVersion = (uploads: OSS.Bucket) =>
  OSS.GetObject(uploads, { versioned: true, includeListObjects: true });
```

No binding grants a permission on object tags. A `CopyObject` from an object that has tags may need `oss:GetObjectTagging` and `oss:PutObjectTagging` on the role as well.

`Aliyun.OSS.bindings` and `Aliyun.FC.bindings` provide every binding of a service at once.

What a binding does depends on its host:

- **`FC.Function` and `RAM.Role`:** the statements go into one custom policy on the role. `ramRole` or `role` on a function names an existing role to use. No access key is created. New permissions on a function get a policy of their own, next to the old one, before the function is updated. The old policy never changes, and it is removed after the update. This needs room for one more custom policy on the role. If the update is refused, only the new policy is taken back. If any attempt ends without a clear answer, such as a server error or a timeout, the update may have happened, even when a repeated request is then refused. The function then keeps both policies until the next deployment, unless Function Compute confirms that it still runs with its earlier role. That deployment removes what is left on the roles it knows. If you give up a move to another role after such a failure and go back, the policy on that role stays until the function is destroyed. A destroy looks through the custom policies of the account and removes every one that belongs to the function, attached or not. It also does so for a function without bindings, whose first binding may have failed. If the caller lacks `ram:ListPoliciesForRole` or `ram:ListPolicies`, it then logs a warning and goes on.
- **A host of another cloud**, such as a Cloudflare Worker: Alchemy creates a RAM role with the statements, and a RAM user that may only assume this role. The host gets the user's access key as `ALCHEMY_ALIYUN_*` variables and exchanges it for a session of one hour.
- **No host:** nothing is created, and calls use `AliyunEnvironment` or the `ALIBABA_CLOUD_*` variables.

A presigned URL ends with the credentials that signed it. In Function Compute these are temporary, so a long `expiresIn` does not outlive them.

RAM takes a moment to show a new role or policy to every server and service. Deployments repeat a request that fails for this reason for about 30 seconds, and fail at once on a permission the deployer lacks. Provide `Aliyun.PropagationRetry` to wait longer:

```ts
import * as Aliyun from "alchemy-aliyun";
import { Layer } from "effect";

export const providers = Aliyun.providers().pipe(
  Layer.provide(Layer.succeed(Aliyun.PropagationRetry, { interval: "1 second", times: 7 })),
);
```

Use `AliyunBindings.withClient()` for an API without a binding, and `RAM.evaluateRamPolicy` to test policies of your own.

### Adoption and safety contracts

- Existing named resources require explicit adoption (`adoptId` for VPC, VSwitch, SecurityGroup, and RDS; Alchemy `--adopt` for named OSS, FC, and DNS resources). Verify existing resource properties before adopting.
- `RDS.ServerlessPostgres` rejects storage shrinking and refuses replacement or deletion while `deletionProtection` is enabled; apply `deletionProtection: false` in a separate deployment first.
- Omitting `ssl` on `RDS.ServerlessPostgres` disables TLS (`sslEnabled: false`), including on adoption. Keep `ssl: { enabled: true }` in the declaration to retain TLS.
- `RDS.ServerlessPostgres` creates missing accounts and databases and calls `rds:GrantAccountPrivilege` (`DBOwner`) when an account is recreated or reported without ownership on the target database.

## Encrypted OSS state

`Aliyun.state({ bucketName, prefix, region, encryption, autoBootstrap })` combines `makeOssState` with Alchemy's `BucketState` codec. Default bucket name is `alchemy-state-<accountId>-<region>` (auto-bootstrap is opt-in).

Use a dedicated private bucket with **versioning never enabled**. Alibaba Cloud OSS disables `x-oss-forbid-overwrite` create-only writes on buckets that have or previously had versioning enabled. Before writing state, the store verifies create-only write and delete semantics, serializes mutations under `.alchemy-mutex/<sha256>` with ownership-verified release retries, and enforces ETag version checks. If a process crashes while holding a mutex, stop all deployers, inspect the state object, and remove only the abandoned mutex object before retrying.

Manage the bucket with `Alchemist.stateLifecycle` instead of `autoBootstrap`:

```ts
import * as Aliyun from "alchemy-aliyun";
import { Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";

const { bootstrap, status, teardown } = Aliyun.Alchemist.stateLifecycle;

export const report = Effect.gen(function* () {
  yield* bootstrap(); // private, encrypted, no public access; keeps the settings of an existing bucket
  return yield* status(); // reads only
}).pipe(
  Effect.provide(Aliyun.AliyunEnvironment.live.pipe(Layer.provide(FetchHttpClient.layer))),
);

export const remove = teardown();
```

`bootstrap` and `autoBootstrap` leave a record in the bucket, `__alchemy_aliyun_store__.json`, that names the bucket, the prefix and the format. `teardown` deletes nothing unless this record is there, every object is state in a format it knows, and no deployment holds a mutex or a lease. That also protects an empty bucket that belongs to someone else. For a state bucket without a record, run `bootstrap` once. `teardown({ force: true })` skips the checks and deletes **every object in the bucket**. Only the value `true` does that, not text such as `"false"`.

## Minimal RAM permissions

Grant the deployer RAM user only the services your stack uses:

- **STS:** `sts:GetCallerIdentity`
- **OSS (state and buckets):** `oss:PutBucket`, `oss:GetBucketInfo`, `oss:DeleteBucket`, `oss:PutBucketAcl`, `oss:PutBucketPublicAccessBlock`, `oss:GetBucketPublicAccessBlock`, `oss:PutBucketEncryption`, `oss:GetBucketEncryption`, `oss:PutBucketCors`, `oss:GetBucketCors`, `oss:DeleteBucketCors`, `oss:PutBucketLifecycle`, `oss:GetBucketLifecycle`, `oss:DeleteBucketLifecycle`, `oss:PutBucketTagging`, `oss:GetBucketTagging`, `oss:DeleteBucketTagging`, `oss:ListObjects`, `oss:GetObject`, `oss:PutObject`, `oss:DeleteObject`, and for `OSS.BucketPolicy` `oss:PutBucketPolicy`, `oss:GetBucketPolicy`, `oss:DeleteBucketPolicy`
- **RAM (roles and bindings):** `ram:CreateRole`, `ram:GetRole`, `ram:UpdateRole`, `ram:DeleteRole`, `ram:CreatePolicy`, `ram:GetPolicy`, `ram:ListPolicyVersions`, `ram:CreatePolicyVersion`, `ram:DeletePolicyVersion`, `ram:UpdatePolicyDescription`, `ram:DeletePolicy`, `ram:AttachPolicyToRole`, `ram:DetachPolicyFromRole`, `ram:ListPoliciesForRole`, `ram:ListPolicies`, `ram:ListEntitiesForPolicy`
- **RAM (users, and hosts of another cloud):** `ram:CreateUser`, `ram:GetUser`, `ram:UpdateUser`, `ram:DeleteUser`, `ram:CreateAccessKey`, `ram:ListAccessKeys`, `ram:UpdateAccessKey`, `ram:DeleteAccessKey`, `ram:AttachPolicyToUser`, `ram:DetachPolicyFromUser`, `ram:ListPoliciesForUser`
- **RAM (groups):** `ram:CreateGroup`, `ram:GetGroup`, `ram:UpdateGroup`, `ram:DeleteGroup`, `ram:AttachPolicyToGroup`, `ram:DetachPolicyFromGroup`, `ram:ListPoliciesForGroup`, `ram:AddUserToGroup`, `ram:RemoveUserFromGroup`, `ram:ListGroupsForUser`
- **VPC / ECS:** `vpc:CreateVpc`, `vpc:DescribeVpcs`, `vpc:ModifyVpcAttribute`, `vpc:DeleteVpc`, `vpc:CreateVSwitch`, `vpc:DescribeVSwitches`, `vpc:ModifyVSwitchAttribute`, `vpc:DeleteVSwitch`, `ecs:CreateSecurityGroup`, `ecs:DescribeSecurityGroups`, `ecs:DescribeSecurityGroupAttribute`, `ecs:ModifySecurityGroupAttribute`, `ecs:AuthorizeSecurityGroup`, `ecs:RevokeSecurityGroup`, `ecs:DeleteSecurityGroup`
- **RDS:** `rds:CreateDBInstance`, `rds:DescribeDBInstanceAttribute`, `rds:ModifyDBInstanceSpec`, `rds:ModifyDBInstanceSSL`, `rds:DescribeDBInstanceSSL`, `rds:ModifyDBInstanceDeletionProtection`, `rds:ModifySecurityIps`, `rds:DescribeAccounts`, `rds:CreateAccount`, `rds:ResetAccountPassword`, `rds:GrantAccountPrivilege`, `rds:DescribeDatabases`, `rds:CreateDatabase`, `rds:DeleteDBInstance`
- **FC 3.0:** `fc:CreateFunction`, `fc:GetFunction`, `fc:UpdateFunction`, `fc:DeleteFunction`, `fc:TagResources`, `fc:UntagResources`, `fc:CreateTrigger`, `fc:GetTrigger`, `fc:UpdateTrigger`, `fc:DeleteTrigger`, `fc:CreateCustomDomain`, `fc:GetCustomDomain`, `fc:UpdateCustomDomain`, `fc:DeleteCustomDomain`, `fc:CreateAlias`, `fc:GetAlias`, `fc:UpdateAlias`, `fc:DeleteAlias`, `fc:PutAsyncInvokeConfig`, `fc:GetAsyncInvokeConfig`, `fc:DeleteAsyncInvokeConfig`, `fc:PutConcurrencyConfig`, `fc:GetConcurrencyConfig`, `fc:DeleteConcurrencyConfig`, plus `ram:PassRole` for the function execution role
- **AliDNS:** `alidns:DescribeDomains`, `alidns:DescribeDomainRecords`, `alidns:DescribeDomainRecordInfo`, `alidns:AddDomainRecord`, `alidns:UpdateDomainRecord`, `alidns:DeleteDomainRecord`

A deployer that may write RAM policies and attach them can give itself any permission. Limit the RAM statements to names with your stack's prefix, for example `acs:ram:*:<account>:role/<stack>-*`.

## Development

```bash
pnpm install --frozen-lockfile
pnpm run verify
```

## License

[MIT](./LICENSE)
