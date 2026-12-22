---
"alchemy-aliyun": minor
---

Add RAM resources, least-privilege runtime bindings and presigned OSS URLs.

- `RAM.Role`, `RAM.Policy`, `RAM.RolePolicyAttachment`, `RAM.User`, `RAM.AccessKey`, `RAM.UserPolicyAttachment`, `RAM.Group`, `RAM.GroupPolicyAttachment` and `RAM.GroupMembership`, plus `RAM.validatePolicyDocument`, `RAM.canonicalizePolicyDocument` and `RAM.evaluateRamPolicy`.
- Runtime bindings for OSS (`GetObject`, `HeadObject`, `PutObject`, `DeleteObject`, `DeleteObjects`, `ListObjectsV2`, `CopyObject`, `PresignGetObject`, `PresignPutObject`) and Function Compute (`InvokeFunction`). Each grants its host only the operation on the bound resource. `versioned` and `includeListObjects` add permissions for object versions and for telling a missing key from a forbidden one.
- `FC.Function` takes a RAM role as `ramRole`, and creates one of its own when a binding needs it. New `FC.Alias`, `FC.AsyncInvokeConfig` and `FC.ConcurrencyConfig`.
- `OSS.BucketObject` and `OSS.BucketPolicy`.
- Deployments wait for new RAM roles and policies to propagate. `PropagationRetry` sets how long.
- `presignOss4Url`, `Arn` helpers and `Alchemist.stateLifecycle`. `teardown` deletes only a state bucket that carries the record `bootstrap` leaves, unless `force` is `true`.
- An error says `uncertain: true` when a request, or an earlier attempt of it, got no clear answer, so the change may have been made. That includes every `AliyunTimeoutError`. An unreadable answer to an RPC or Function Compute request is now an `AliyunApiError` with the code `MalformedResponse`.
- New subpaths `./RAM`, `./Arn`, `./Bindings` and `./Alchemist`. `./OSS` and `./RDS` now export the whole service.
