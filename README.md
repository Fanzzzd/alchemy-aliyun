# alchemy-aliyun

Alibaba Cloud (Aliyun) provider for [Alchemy v2](https://github.com/alchemy-run/alchemy) and [Effect v4](https://effect.website).

44 resources and 25 runtime bindings for 12 services. A binding gives a function the permission for one operation on one resource, so a stack needs no RAM policies written by hand.

Zero Alibaba Cloud SDK dependencies. Native request signing for the OpenAPI (`ACS3-HMAC-SHA256`), OSS (`OSS4-HMAC-SHA256`), Message Service and Log Service, built on Node `crypto`, Effect `HttpClient`, and Zod response decoding.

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

The next step is a function that may only do what its code does. This one reads new uploads and one secret:

```ts
import * as Aliyun from "alchemy-aliyun";
import { Config, Effect, Layer } from "effect";

export const resources = Effect.gen(function* () {
  const uploads = yield* Aliyun.OSS.Bucket("Uploads", {});
  const token = yield* Aliyun.KMS.Secret("Token", {
    secretData: yield* Config.Redacted("APP_TOKEN"),
  });

  const inspect = yield* Aliyun.FC.Function(
    "Inspect",
    Effect.gen(function* () {
      yield* Aliyun.OSS.GetObject(uploads);
      yield* Aliyun.KMS.GetSecretValue(token);
      return {
        runtime: "nodejs22" as const,
        handler: "index.handler",
        code: { ossBucketName: "my-code", ossObjectName: "inspect.zip" },
        environmentVariables: { UPLOADS: uploads.bucketName, TOKEN: token.secretName },
      };
    }).pipe(Effect.provide(Layer.mergeAll(Aliyun.OSS.bindings, Aliyun.KMS.bindings))),
  );

  yield* Aliyun.OSS.BucketEventSource("NewUploads", {
    bucket: uploads,
    function: inspect,
    events: ["oss:ObjectCreated:*"],
    prefix: "uploads/",
  });
});
```

The deployment creates two RAM roles. The function runs as the first, which may call `oss:GetObject` on the objects of this bucket and `kms:GetSecretValue` on this secret. OSS assumes the second to invoke this one function. See [Runtime bindings](#runtime-bindings) for the code inside the function.

Two complete stacks are in the repository:

- [examples/basic](./examples/basic/alchemy.run.ts) is a bucket and its state.
- [examples/fullstack](./examples/fullstack/README.md) is a web application on your own domain: a VPC, PostgreSQL, Redis, uploads with events, secrets, logs, a certificate and three functions, each with a role of its own.

## Services

| Service | Resources | Runtime bindings |
| --- | --- | --- |
| `RAM`, access management | `Role`, `Policy`, `User`, `Group`, `AccessKey`, attachments and memberships | |
| `OSS`, object storage | `Bucket`, `BucketObject`, `BucketPolicy`, `BucketEventSource` | `GetObject`, `HeadObject`, `PutObject`, `DeleteObject`, `DeleteObjects`, `ListObjectsV2`, `CopyObject`, `PresignGetObject`, `PresignPutObject` |
| `VPC`, networks | `Vpc`, `VSwitch`, `SecurityGroup`, `Eip`, `NatGateway`, `SnatEntry`, `RouteTable`, `RouteEntry` | |
| `RDS`, PostgreSQL | `ServerlessPostgres` | |
| `KVStore`, Tair and Redis | `Instance` | |
| `FC`, Function Compute 3.0 | `Function`, `Trigger`, `CustomDomain`, `Alias`, `AsyncInvokeConfig`, `ConcurrencyConfig` | `InvokeFunction` |
| `DNS`, AliDNS | `Domain`, `Record`, `RecordSet` | `DescribeDomainRecords`, `AddDomainRecord` |
| `KMS`, keys and secrets | `Key`, `Alias`, `Secret`, and `Aliyun.Secrets` for the config of a stack | `Encrypt`, `Decrypt`, `GenerateDataKey`, `GetSecretValue`, `PutSecretValue` |
| `MNS`, Message Service | `Queue`, `Topic`, `Subscription` | `SendMessage`, `BatchSendMessage`, `ReceiveMessage`, `DeleteMessage`, `PublishMessage` |
| `SLS`, Log Service | `Project`, `Logstore`, `Index` | `PutLogs`, `GetLogs` |
| `CR`, Container Registry | `Namespace`, `Repository` | `GetAuthorizationToken` |
| `CAS`, certificates | `Certificate` | |

`Aliyun.state()` keeps the state of your stacks encrypted in OSS, and `Alchemist.stateLifecycle` manages its bucket.

Further reading:

- [docs/services.md](./docs/services.md): every resource, binding, API version and RAM permission, generated from the code
- [docs/architecture.md](./docs/architecture.md): signers, least privilege, how a function changes its role, regions, retries
- [docs/gates.md](./docs/gates.md): the twelve quality gates, compared with those of `@alchemy.run/aws`

## Subpath exports

Import from the root namespace or individual service modules:

```ts
import * as Aliyun from "alchemy-aliyun";
import * as OSS from "alchemy-aliyun/OSS";
import * as RAM from "alchemy-aliyun/RAM";
import * as VPC from "alchemy-aliyun/VPC";
import * as RDS from "alchemy-aliyun/RDS";
import * as KVStore from "alchemy-aliyun/KVStore";
import * as FC from "alchemy-aliyun/FC";
import * as DNS from "alchemy-aliyun/DNS";
import * as KMS from "alchemy-aliyun/KMS";
import * as MNS from "alchemy-aliyun/MNS";
import * as SLS from "alchemy-aliyun/SLS";
import * as CAS from "alchemy-aliyun/CAS";
import * as CR from "alchemy-aliyun/CR";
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
| `OSS.BucketEventSource` | Invokes a function for the events of a bucket (`oss:ObjectCreated:*` by default), with a `prefix` and a `suffix`. Creates the trigger and a role for OSS that may invoke this one function |
| `RAM.Role`, `RAM.Policy`, `RAM.RolePolicyAttachment` | Roles from a trust document or `trustService`, custom policies that prune their oldest unused version at RAM's limit of five, attachments of custom and system policies |
| `RAM.User`, `RAM.AccessKey`, `RAM.UserPolicyAttachment` | Users and access keys for code outside Alibaba Cloud. The key secret is sealed in state |
| `RAM.Group`, `RAM.GroupPolicyAttachment`, `RAM.GroupMembership` | User groups, the policies all members get, and one user's membership. Other members stay untouched |
| `VPC.Vpc`, `VPC.VSwitch`, `VPC.SecurityGroup` | VPC networking and declarative ECS IPv4 ingress reconciliation (revokes undeclared IPv4 ingress rules before authorizing new rules; supports `adoptId`) |
| `VPC.Eip`, `VPC.NatGateway`, `VPC.SnatEntry` | Elastic IP addresses (`bandwidth` changes in place), enhanced NAT gateways that hold a list of them, and the switches or CIDR blocks that go out through them |
| `VPC.RouteTable`, `VPC.RouteEntry` | Custom route tables with their switches, and single routes to an instance, a network interface, a NAT gateway and other next hops |
| `RDS.ServerlessPostgres` | PostgreSQL 17.0 Serverless (`serverless_basic` / `serverless_standard`), 0.5 to 2+ RCU elastic scaling, `autoPause`, `switchForce`, split disk expansion and serverless spec updates, VPC-only endpoint, TLS (`ssl: { enabled: true, caType: "aliyun" }`), deletion protection, automatic owner account, database, and `DBOwner` privilege reconciliation |
| `KVStore.Instance` | Tair and Redis inside a VPC: `instanceClass`, `engineVersion`, `shardCount`, a second zone, allow list, TLS, and a sealed `connectionString`. `instanceClass` and `shardCount` change in place, another `engineVersion` replaces the instance. `deletionProtection` is on unless you turn it off |
| `FC.Function` | Node.js, custom runtime (`custom.debian12`), or container image; inline base64 ZIP, ZIP bytes, or OSS code object (`codeHash` drives local diffs; optional decimal `crc64Checksum` sent to FC); VPC attachment, RAM execution role by ARN (`role`) or resource (`ramRole`), a role of its own when a binding needs one, tags, and Redacted environment secrets |
| `FC.Alias`, `FC.AsyncInvokeConfig`, `FC.ConcurrencyConfig` | Aliases with weighted traffic, event age, retries and destinations of asynchronous invocations, reserved concurrency |
| `FC.Trigger`, `FC.CustomDomain` | HTTP and timer triggers, custom domain routes, HTTPS certificates, TLS minimum version, and WAF configuration |
| `DNS.Domain` | A domain in AliDNS with its name servers. Keeps a domain that still has records, unless `forceDestroy` is `true` |
| `DNS.Record`, `DNS.RecordSet`, `DNS.Adapter` | Global AliDNS (`alidns.aliyuncs.com`) record management, Alchemy `DNS.Adapter({ zone })` for aliases, alias sets, and DNS-01 TXT records, longest-suffix zone inference, and case/trailing-dot normalization |
| `KMS.Key`, `KMS.Alias` | Keys in the default store or a KMS instance (`dkmsInstanceId`), `enabled`, and aliases that move to another key in place. Deleting a key schedules its deletion after `pendingWindowInDays` (30) |
| `KMS.Secret` | Secrets of Secrets Manager, whose value becomes a new version when it changes. A deleted secret can be restored for `recoveryWindowInDays` (30), unless `forceDeleteWithoutRecovery` is `true` |
| `MNS.Queue`, `MNS.Topic`, `MNS.Subscription` | Message Service queues and topics, and subscriptions that deliver to HTTP endpoints or queues, with a filter tag |
| `SLS.Project`, `SLS.Logstore`, `SLS.Index` | Log Service projects, logstores with their retention and storage tiers, and the index of a logstore |
| `CAS.Certificate` | Your own certificates in Certificate Management Service. A new certificate or key replaces the old one |
| `CR.Namespace`, `CR.Repository` | Namespaces and repositories of a Container Registry Enterprise Edition instance, private unless you say otherwise, with immutable tags |

A `CAS.Certificate` fits `FC.CustomDomain` as it is, and a function writes its logs to a logstore:

```ts
import * as Aliyun from "alchemy-aliyun";
import { Config, Effect } from "effect";

const resources = Effect.gen(function* () {
  const project = yield* Aliyun.SLS.Project("Logs", {});
  const store = yield* Aliyun.SLS.Logstore("AppLogs", { projectName: project.projectName, ttl: 90 });
  yield* Aliyun.SLS.Index("AppIndex", {
    projectName: store.projectName,
    logstoreName: store.logstoreName,
    line: {},
  });
  const app = yield* Aliyun.FC.Function("App", {
    runtime: "nodejs22",
    handler: "index.handler",
    code: { ossBucketName: "my-code", ossObjectName: "app.zip" },
    logConfig: { project: store.projectName, logstore: store.logstoreName },
  });
  const certificate = yield* Aliyun.CAS.Certificate("Certificate", {
    certificate: yield* Config.String("TLS_CERTIFICATE"),
    privateKey: yield* Config.Redacted("TLS_PRIVATE_KEY"),
  });
  yield* Aliyun.FC.CustomDomain("Domain", {
    domainName: "app.example.com",
    protocol: "HTTP,HTTPS",
    certConfig: certificate,
    routeConfig: { routes: [{ path: "/*", functionName: app.functionName, qualifier: "LATEST" }] },
  });
});
```

Function Compute writes logs as the role of the function. A role that Alchemy creates for the function, or one that takes the permissions of its bindings, also gets `log:PostLogStoreLogs` on that logstore. A `role` or `ramRole` on a function without bindings stays as it is and has to allow this itself.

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
| `KMS.Encrypt`, `KMS.Decrypt`, `KMS.GenerateDataKey` | `kms:Encrypt`, `kms:Decrypt`, `kms:GenerateDataKey` on that key | |
| `KMS.GetSecretValue`, `KMS.PutSecretValue` | `kms:GetSecretValue`, `kms:PutSecretValue` on that secret. For a secret with an `encryptionKeyId`, also `kms:Decrypt` or `kms:GenerateDataKey` on that key | |
| `MNS.SendMessage`, `MNS.BatchSendMessage` | `mns:SendMessage` on the messages of that queue | |
| `MNS.ReceiveMessage`, `MNS.DeleteMessage` | `mns:ReceiveMessage`, `mns:DeleteMessage` on the messages of that queue | |
| `MNS.PublishMessage` | `mns:PublishMessage` on the messages of that topic | |
| `SLS.PutLogs`, `SLS.GetLogs` | `log:PostLogStoreLogs`, `log:GetLogStoreLogs` on that logstore | |
| `CR.GetAuthorizationToken` | `cr:GetAuthorizationToken` on that instance | |
| `DNS.DescribeDomainRecords`, `DNS.AddDomainRecord` | `alidns:DescribeDomainRecords`, `alidns:AddDomainRecord` on that one domain, in the account that deploys. A wildcard is refused | |

Two options widen a grant, and both are off unless you set them where you bind:

- **`versioned`** allows requests with a `versionId`. OSS checks a separate permission for them, and it reaches every version the bucket keeps.
- **`includeListObjects`** on `GetObject` and `HeadObject` adds `oss:ListObjects` on the bucket. OSS may answer a missing key with 403 to a caller that cannot list the bucket. With the option it fails with `AliyunNotFoundError`, and the host can list every key.

```ts
import * as OSS from "alchemy-aliyun/OSS";

export const readAnyVersion = (uploads: OSS.Bucket) =>
  OSS.GetObject(uploads, { versioned: true, includeListObjects: true });
```

`KMS.Decrypt` compares the key in the answer of KMS with its own, and fails for the data of another key. RAM cannot do that for a role that may use both keys.

No binding grants a permission on object tags. A `CopyObject` from an object that has tags may need `oss:GetObjectTagging` and `oss:PutObjectTagging` on the role as well.

Some bindings need more than their own grant:

- A secret that a key of yours encrypts needs a permission on that key too. A binding asks for it if the `KMS.Secret` has its `encryptionKeyId` in its props, or if you give it with the name of the secret, `{ secretName, arn, encryptionKeyId }`.
- A key named by its alias needs its `arn` as well, `{ keyId: "alias/app", arn }`, because RAM checks the key. `KMS.Decrypt` fails without it, and also if `arn` is not `acs:kms:<region>:<account>:key/<id>` or names another key than `keyId`.
- `CR.GetAuthorizationToken` returns a login with the registry permissions of its caller. Without `cr:PullRepository` or `cr:PushRepository` on the role, the login can do nothing. No binding grants them.

The MNS bindings take `{ internal: true }` to use the endpoint inside a VPC. It is off by default and does not change the grant.

`MNS.ReceiveMessage` hides what it receives, so a request without a clear answer is not repeated, and a 503 of a busy server is none. It fails with `uncertain: true`, and messages it may have taken come back after the `visibilityTimeout` of the queue.

`Aliyun.OSS.bindings` and `Aliyun.FC.bindings` provide every binding of a service at once, and so do those of `KMS`, `MNS`, `SLS`, `CR` and `DNS`.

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

- Existing resources require explicit adoption: `adoptId` for `VPC.Vpc`, `VPC.VSwitch`, `VPC.SecurityGroup`, `RDS.ServerlessPostgres` and `KVStore.Instance`, and Alchemy's `--adopt` for what has a name of its own, such as buckets, functions, domains and routes. Verify existing resource properties before adopting. A resource that appears between the plan and the change is refused as well, and the next deployment can adopt it.
- `RDS.ServerlessPostgres` rejects storage shrinking and refuses replacement or deletion while `deletionProtection` is enabled; apply `deletionProtection: false` in a separate deployment first.
- Omitting `ssl` on `RDS.ServerlessPostgres` disables TLS (`sslEnabled: false`), including on adoption. Keep `ssl: { enabled: true }` in the declaration to retain TLS.
- `RDS.ServerlessPostgres` creates missing accounts and databases and calls `rds:GrantAccountPrivilege` (`DBOwner`) when an account is recreated or reported without ownership on the target database.
- `KVStore.Instance` refuses replacement and deletion until `deletionProtection: false` is deployed. `forceUpgrade: true` changes the size even when Alibaba Cloud advises against it.
- A NAT gateway puts a route for `0.0.0.0/0` into the system route table of its VPC. A `VPC.RouteEntry` for the same route needs `--adopt`.
- Moving a switch from one `VPC.RouteTable` to another takes two deployments: remove it from the first, then add it to the second.
- `OSS.BucketEventSource` refuses a trigger of the same name that is not its own, and leaves it alone when the stack is destroyed. Its own trigger has the ID it recorded and is for its bucket.
- Some changes to a `KMS.Secret`, `SLS.Project`, `CAS.Certificate` or `MNS.Subscription` replace it. With a name of your own, the old one is deleted first, because the name can exist only once. `SLS.Project` then loses its logs. A `KMS.Secret` keeps its name through its recovery window, so such a replacement fails until `forceDeleteWithoutRecovery: true` is deployed. Generated names avoid all of this.
- A `CAS.Certificate` with other contents under the same name is refused, also when it shows up during the deployment. `--adopt` deletes it and uploads yours.
- Elsewhere `--adopt` refuses what cannot be changed to match: an `MNS.Subscription` with another `endpoint`, `filterTag` or `notifyContentFormat`, an `SLS.Project` with another `dataRedundancyType`, and a `KMS.Secret` with another key or instance.
- Removing the `encryptionKeyId` of a `KMS.Secret` or the `filterTag` of an `MNS.Subscription` replaces it, like changing it.
- Deploying a `KMS.Secret` whose name is still in its recovery window needs `--adopt`. It restores the secret and adds the new value as a version.
- Only the value `true` turns on `forceDeleteWithoutRecovery`, `forceDelete`, `forceDestroy` and `forceUpgrade`, not text such as `"true"`.

## Secrets from KMS Secrets Manager

`Aliyun.Secrets` loads the secrets under a prefix into the config of a stack. `my-app/prod/API_KEY` becomes `API_KEY`:

```ts
import * as Alchemy from "alchemy";
import * as Aliyun from "alchemy-aliyun";
import { Config, Effect } from "effect";

export default Alchemy.Stack(
  "my-app",
  {
    providers: Aliyun.providers(),
    state: Aliyun.state(),
    secrets: [Aliyun.Secrets(({ stage }) => ({ prefix: `my-app/${stage}/` }))],
  },
  Effect.gen(function* () {
    const apiKey = yield* Config.Redacted("API_KEY");
    yield* Aliyun.FC.Function("App", {
      runtime: "nodejs22",
      handler: "index.handler",
      code: { ossBucketName: "my-code", ossObjectName: "app.zip" },
      environmentVariables: { API_KEY: apiKey },
    });
  }),
);
```

- It uses the login of the stack's resources and never writes to `process.env`. A variable of your shell wins over a secret of the same name.
- It skips names with another `/` after the prefix, binary secrets, and secrets that wait for their deletion. A secret it cannot read fails the deployment.
- It only reads. Create the secrets with `KMS.Secret` in another stack, or by hand.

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

[docs/services.md](./docs/services.md) lists, for each service, every operation a deployment sends, its RAM action and the resource RAM checks it on. The audits hold the list to the requests the package really sends. Grant the deployer only the services your stack uses, and always:

- `sts:GetCallerIdentity`, unless `ALIBABA_CLOUD_ACCOUNT_ID` is set
- `oss:GetObject`, `oss:PutObject` and `oss:DeleteObject` on the objects of the state bucket, and `oss:ListObjects` on the bucket
- with functions, bindings or bucket events, the `ram:` actions for roles and policies, and `ram:PassRole` on the roles of your functions and event sources

A deployer that may write RAM policies and attach them can give itself any permission. Limit the RAM statements to names with your stack's prefix, for example `acs:ram:*:<account>:role/<stack>-*`.

## Quality gates

Every change passes twelve gates on Node.js 22 and 24. The ones that say most about a provider:

- **Minimal grants.** An audit runs every binding with every combination of its options, and fails if a grant names more than the one operation on the one resource.
- **Requests as documented.** Another audit captures everything the built package sends, down to the bytes of the body, and compares it with the official API metadata. It checks the signatures with code of its own.
- **Audits that are tested.** Mutation tests put deliberate mistakes into a copy of the repository and expect the audits to find them.
- **Permissions in tests.** An emulated account decides every request with the RAM policies that were deployed. The full-stack example runs against it with the roles of its functions.
- **The package itself.** `publint --strict`, `attw`, and a new project that installs the packed tarball.

[docs/gates.md](./docs/gates.md) has all twelve, how they compare with `@alchemy.run/aws`, and what they cannot show. No gate deploys to a live account.

## Development

```bash
pnpm install --frozen-lockfile
pnpm run verify
```

## License

[MIT](./LICENSE)
