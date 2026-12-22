# Fullstack example

A small upload service on 21 resources in Hong Kong (`cn-hongkong`). [alchemy.run.ts](./alchemy.run.ts) declares them, and [functions.ts](./functions.ts) is the code of its three functions.

| Part    | Resources                                                                                                                               |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Network | `VPC.Vpc`, `VPC.VSwitch`, `VPC.SecurityGroup`                                                                                           |
| Data    | `RDS.ServerlessPostgres` and `KVStore.Instance`, both with TLS and an address inside the VPC only, and a private `OSS.Bucket`           |
| Secrets | `Aliyun.Secrets` loads the passwords for the deployment. Three `KMS.Secret`s hold what the functions read when they run                 |
| Code    | `FC.Function` three times: `Web` behind an HTTP `FC.Trigger`, `Inspect` behind an `OSS.BucketEventSource`, and `CleanUp` behind a timer |
| Logs    | `SLS.Project`, `SLS.Logstore` and `SLS.Index`                                                                                           |
| Address | `DNS.Record`, `CAS.Certificate` and `FC.CustomDomain`                                                                                   |

The stack declares no RAM role and no policy. Each function lists its bindings, and Alchemy creates a role that allows nothing but these and writing the function's logs:

| Function  | Bindings                                                             | What its role allows                                                                               |
| --------- | -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `Web`     | `OSS.PresignGetObject`, `OSS.PresignPutObject`, `KMS.GetSecretValue` | `oss:GetObject` and `oss:PutObject` on the bucket's objects, `kms:GetSecretValue` on three secrets |
| `Inspect` | `OSS.GetObject`                                                      | `oss:GetObject` on the bucket's objects                                                            |
| `CleanUp` | `OSS.ListObjectsV2`, `OSS.DeleteObjects`                             | `oss:ListObjects` on the bucket, `oss:DeleteObject` on its objects                                 |

[test/fullStack.test.ts](../../test/fullStack.test.ts) deploys this stack to the mock account, compares these roles, and runs the three functions with them.

## Before the first deployment

1. **Domain.** Set `DEPLOY_DOMAIN`, for example `app.example.com`. Its domain, here `example.com`, has to be in Alibaba Cloud DNS. `DNS.Domain` can add it. Stage `prod` serves `DEPLOY_DOMAIN` itself, and any other stage serves `<stage>.<DEPLOY_DOMAIN>`.
2. **Function Compute.** Open its console once and accept the service-linked role `AliyunServiceRoleForFC`. Function Compute uses [this role](https://help.aliyun.com/zh/functioncompute/service-linked-role-of-function-compute) to reach your VPC.
3. **Code.** Build a ZIP with the functions and the root certificates of RDS and Tair, which their consoles offer for download, as `certs/aliyun-ca.pem`. Then upload it to a bucket in the same region:

   ```bash
   pnpm dlx rolldown examples/fullstack/functions.ts --platform node --format esm --no-code-splitting --file functions.mjs
   zip -r functions.zip functions.mjs certs/aliyun-ca.pem
   shasum -a 256 functions.zip
   ```

4. **Secrets.** Create them in Secrets Manager under `example-app/<stage>/`, for example `example-app/staging/RDS_PASSWORD`. A variable of the same name in your shell wins, so CI can also pass them in.

| Variable                                                         | Meaning                                                              | Default         |
| ---------------------------------------------------------------- | -------------------------------------------------------------------- | --------------- |
| `ALIBABA_CLOUD_ACCESS_KEY_ID`, `ALIBABA_CLOUD_ACCESS_KEY_SECRET` | The deployer, with `ALIBABA_CLOUD_SECURITY_TOKEN` for a session      |                 |
| `ALCHEMY_STATE_PASSPHRASE`                                       | Seals the secrets in the state. Keep a copy somewhere else           |                 |
| `DEPLOY_DOMAIN`                                                  | See above                                                            |                 |
| `ALIYUN_ZONE_ID`                                                 | The zone of the switch and the databases                             | `cn-hongkong-b` |
| `FC_CODE_BUCKET`, `FC_CODE_KEY`, `FC_CODE_SHA256`                | Where the ZIP is, and its digest. A new digest updates the functions |                 |
| `TLS_CERTIFICATE`                                                | The certificate for the domain and its chain, PEM encoded            |                 |
| `DELETION_PROTECTION`                                            | Keeps both databases                                                 | `true`          |

| Secret                           | Meaning                                                                |
| -------------------------------- | ---------------------------------------------------------------------- |
| `RDS_PASSWORD`, `REDIS_PASSWORD` | The passwords of the databases                                         |
| `APP_TOKEN`                      | What a request to `Web` has to send as `Authorization: Bearer <token>` |
| `TLS_PRIVATE_KEY`                | The key of `TLS_CERTIFICATE`, PEM encoded                              |

## Deploy

```bash
pnpm exec alchemy plan examples/fullstack/alchemy.run.ts --stage staging
pnpm exec alchemy deploy examples/fullstack/alchemy.run.ts --stage staging
curl -X POST -H "Authorization: Bearer $APP_TOKEN" "https://staging.$DEPLOY_DOMAIN/uploads"
```

The databases cost money for as long as they exist. To remove the stack, deploy it once with `DELETION_PROTECTION=false`, and then destroy it:

```bash
DELETION_PROTECTION=false pnpm exec alchemy deploy examples/fullstack/alchemy.run.ts --stage staging
DELETION_PROTECTION=false pnpm exec alchemy destroy examples/fullstack/alchemy.run.ts --stage staging
```

A bucket that still has objects is not deleted. Empty it first, or set `forceDestroy: true` on `OSS.Bucket`.
