# alchemy-aliyun

## 0.2.1

### Patch Changes

- [`7f94efc`](https://github.com/Fanzzzd/alchemy-aliyun/commit/7f94efc8dab0e881a57ed0a4449698421b505a07) Thanks [@Fanzzzd](https://github.com/Fanzzzd)! - Retry transient Alibaba Cloud FC `409 ConcurrentUpdateError` responses with bounded backoff without retrying other `409` conflicts.

## 0.2.0

### Patch Changes

- Fix `RDS.ServerlessPostgres` SSL management and database ownership detection on live Alibaba Cloud RDS PostgreSQL Serverless instances:
  - Detect built-in database proxy endpoints (`.rwlb.*` / `ProxyType: 2`) and manage TLS via `DescribeDBProxy`, `GetDbProxyInstanceSsl`, and `ModifyDbProxyInstanceSsl` instead of `ModifyDBInstanceSSL`.
  - Recognize PostgreSQL database ownership from `DescribeDatabases.Accounts.AccountPrivilegeInfo` (`ALL` / `DBOwner`) when `DescribeAccounts` returns an empty `DatabasePrivilege` list.

### Minor Changes

- [#2](https://github.com/Fanzzzd/alchemy-aliyun/pull/2) [`0a59804`](https://github.com/Fanzzzd/alchemy-aliyun/commit/0a598040441f839f5b1e43293102224d03027dea) Thanks [@Fanzzzd](https://github.com/Fanzzzd)! - Add KMS, Message Service, Log Service, certificates and Container Registry.

  - `KMS.Key`, `KMS.Alias` and `KMS.Secret`, with the bindings `KMS.Encrypt`, `KMS.Decrypt`, `KMS.GenerateDataKey`, `KMS.GetSecretValue` and `KMS.PutSecretValue`. Deleting a key schedules its deletion, and a deleted secret can be restored unless `forceDeleteWithoutRecovery` is `true`. `KMS.Decrypt` refuses the data of any key but its own. The bindings of a secret with an `encryptionKeyId` also get the permission they need on that key.
  - `Aliyun.Secrets` loads the secrets of a stack from KMS Secrets Manager.
  - `MNS.Queue`, `MNS.Topic` and `MNS.Subscription`, with the bindings `MNS.SendMessage`, `MNS.BatchSendMessage`, `MNS.ReceiveMessage`, `MNS.DeleteMessage` and `MNS.PublishMessage`. Receiving is not repeated without a clear answer, because it hides messages.
  - `SLS.Project`, `SLS.Logstore` and `SLS.Index`, with the bindings `SLS.PutLogs` and `SLS.GetLogs`.
  - `CAS.Certificate`, which `FC.CustomDomain` takes as `certConfig`.
  - `CR.Namespace` and `CR.Repository` for Enterprise Edition, with the binding `CR.GetAuthorizationToken`.
  - `FC.Function` with a `logConfig` gives its role `log:PostLogStoreLogs` on that logstore, if the role is its own or takes the permissions of bindings.
  - `signMnsRequest`, `signSlsRequest`, and `Arn` helpers for the new services.
  - New subpaths `./KMS`, `./MNS`, `./SLS`, `./CAS` and `./CR`.
  - Fixed: a function bound to two functions of the same name in different regions, both given by ARN, got `fc:InvokeFunction` on one of them only.

- [#3](https://github.com/Fanzzzd/alchemy-aliyun/pull/3) [`2a81c66`](https://github.com/Fanzzzd/alchemy-aliyun/commit/2a81c66ac326c7066a0f1aecd4ddccb22f296a2d) Thanks [@Fanzzzd](https://github.com/Fanzzzd)! - Add NAT gateways and routes, Tair (Redis), domains, and functions for bucket events.

  - `VPC.Eip`, `VPC.NatGateway`, `VPC.SnatEntry`, `VPC.RouteTable` and `VPC.RouteEntry`. A gateway takes its addresses as `allocationIds`, and new ones arrive before old ones leave. `forceDelete` deletes a gateway with everything on it, and only the value `true` turns it on.
  - `KVStore.Instance`, a Tair or Redis instance inside a VPC with an allow list, TLS and a sealed `connectionString`. It refuses deletion and replacement until `deletionProtection: false` is deployed. New subpath `./KVStore`.
  - `DNS.Domain`, which keeps a domain that still has records unless `forceDestroy` is `true`, and the bindings `DNS.DescribeDomainRecords` and `DNS.AddDomainRecord`. Adding a record is not repeated without a clear answer. Both grant on one domain in one account, and refuse `*` as a name or `arn` before there is a grant.
  - `OSS.BucketEventSource` invokes a function for the events of a bucket. It creates the trigger and a role that OSS assumes, with `fc:InvokeFunction` on that function only.
  - Replacements compare the region a resource is in with the region of the new one, so a resource of the same name in another region is created before the old one goes.
  - A resource that appears between the plan and the change is never taken over without `--adopt`. That holds for all of the above, and now also for the `adoptId` of `VPC.Vpc`, `VPC.VSwitch` and `VPC.SecurityGroup`.
  - Fixed: a failed check of an `adoptId` left the stack of a `VPC.Vpc`, `VPC.VSwitch`, `VPC.SecurityGroup` or `RDS.ServerlessPostgres` stuck.
  - New `docs/services.md` with every operation and its RAM permission. The names of the asynchronous configuration permissions in the README were wrong: they are `fc:PutFunctionAsyncInvokeConfig`, `fc:GetFunctionAsyncInvokeConfig` and `fc:DeleteFunctionAsyncInvokeConfig`.

- [#1](https://github.com/Fanzzzd/alchemy-aliyun/pull/1) [`31ddd21`](https://github.com/Fanzzzd/alchemy-aliyun/commit/31ddd21ad7a4fa23e99c88f02abee2f1a612b753) Thanks [@Fanzzzd](https://github.com/Fanzzzd)! - Add RAM resources, least-privilege runtime bindings and presigned OSS URLs.

  - `RAM.Role`, `RAM.Policy`, `RAM.RolePolicyAttachment`, `RAM.User`, `RAM.AccessKey`, `RAM.UserPolicyAttachment`, `RAM.Group`, `RAM.GroupPolicyAttachment` and `RAM.GroupMembership`, plus `RAM.validatePolicyDocument`, `RAM.canonicalizePolicyDocument` and `RAM.evaluateRamPolicy`.
  - Runtime bindings for OSS (`GetObject`, `HeadObject`, `PutObject`, `DeleteObject`, `DeleteObjects`, `ListObjectsV2`, `CopyObject`, `PresignGetObject`, `PresignPutObject`) and Function Compute (`InvokeFunction`). Each grants its host only the operation on the bound resource. `versioned` and `includeListObjects` add permissions for object versions and for telling a missing key from a forbidden one.
  - `FC.Function` takes a RAM role as `ramRole`, and creates one of its own when a binding needs it. New `FC.Alias`, `FC.AsyncInvokeConfig` and `FC.ConcurrencyConfig`.
  - `OSS.BucketObject` and `OSS.BucketPolicy`.
  - Deployments wait for new RAM roles and policies to propagate. `PropagationRetry` sets how long.
  - `presignOss4Url`, `Arn` helpers and `Alchemist.stateLifecycle`. `teardown` deletes only a state bucket that carries the record `bootstrap` leaves, unless `force` is `true`.
  - An error says `uncertain: true` when a request, or an earlier attempt of it, got no clear answer, so the change may have been made. That includes every `AliyunTimeoutError`. An unreadable answer to an RPC or Function Compute request is now an `AliyunApiError` with the code `MalformedResponse`.
  - New subpaths `./RAM`, `./Arn`, `./Bindings` and `./Alchemist`. `./OSS` and `./RDS` now export the whole service.

## 0.1.0

Initial release of the Alibaba Cloud (Aliyun) provider for Alchemy v2 and Effect v4:

- Native `ACS3-HMAC-SHA256` and `OSS4-HMAC-SHA256` request signers with zero Alibaba Cloud SDK dependencies
- On-demand RAM / STS credential resolution (`Aliyun.providers()`, `AliyunAuth`, `AliyunEnvironment`)
- Encrypted OSS `StateStore` (`Aliyun.state()`) with create-only mutex locking, ETag concurrency checks, and preflight verification
- `OSS.Bucket`, `VPC.Vpc`, `VPC.VSwitch`, `VPC.SecurityGroup`, `RDS.ServerlessPostgres`, `FC.Function`, `FC.Trigger`, `FC.CustomDomain`, `DNS.Record`, `DNS.RecordSet`, and `DNS.Adapter`
