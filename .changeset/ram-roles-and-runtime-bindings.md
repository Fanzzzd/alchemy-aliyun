---
"alchemy-aliyun": minor
---

Add RAM resources, least-privilege runtime bindings and presigned OSS URLs.

- `RAM.Role`, `RAM.Policy`, `RAM.RolePolicyAttachment`, `RAM.User`, `RAM.AccessKey` and `RAM.UserPolicyAttachment`, plus `RAM.validatePolicyDocument`, `RAM.canonicalizePolicyDocument` and `RAM.evaluateRamPolicy`.
- Runtime bindings for OSS (`GetObject`, `HeadObject`, `PutObject`, `DeleteObject`, `DeleteObjects`, `ListObjectsV2`, `CopyObject`, `PresignGetObject`, `PresignPutObject`) and Function Compute (`InvokeFunction`). Each grants its host only the operation on the bound resource.
- `FC.Function` takes a RAM role as `ramRole`, and creates one of its own when a binding needs it. New `FC.Alias`, `FC.AsyncInvokeConfig` and `FC.ConcurrencyConfig`.
- `OSS.BucketObject` and `OSS.BucketPolicy`.
- `presignOss4Url`, `Arn` helpers and `Alchemist.stateLifecycle`.
- New subpaths `./RAM`, `./Arn`, `./Bindings` and `./Alchemist`. `./OSS` and `./RDS` now export the whole service.
