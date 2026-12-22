# Fullstack example

Provisions an isolated Hong Kong (`cn-hongkong`) stack using `alchemy-aliyun`:

- `VPC.Vpc`, `VPC.VSwitch`, and `VPC.SecurityGroup`
- Private `OSS.Bucket` with CORS for the application domain
- `RDS.ServerlessPostgres` (PostgreSQL 17.0, VPC-only, TLS enabled, deletion protection enabled by default)
- Two `FC.Function` services (`Web` behind an HTTP trigger and `Timers` behind scheduled cron triggers)
- `DNS.Record` (CNAME created before custom domain verification) and `FC.CustomDomain` (HTTPS)
- Encrypted OSS state via `Aliyun.state()` for non-local stages

## Prerequisites

1. **AliDNS zone:** Delegate or host your domain in Alibaba Cloud DNS and set `ALIYUN_DNS_ZONE` (for example, `yourdomain.com`). Stage `prod` serves `app.<zone>`; other stages serve `<stage>.app.<zone>`.
2. **FC deployment archive:** Build a Linux-compatible ZIP containing `/code/bin/node`, `server.mjs`, `timer.mjs`, the verified Alibaba Cloud RDS root CA bundle at `certs/aliyun-rds-ca.pem`, and your production dependencies. Upload the archive to a regional OSS bucket and record its bucket name, object key, 64-char hex SHA-256 (`FC_CODE_SHA256`), and optional decimal OSS CRC-64ECMA (`FC_CODE_CRC64`).
3. **FC execution role:** Create a RAM role trusted by `fc.aliyuncs.com` with VPC network interface permissions and pass its ARN in `FC_ROLE_ARN`.
4. **TLS certificate:** Supply a PEM certificate (`FC_CERTIFICATE`) and private key (`FC_PRIVATE_KEY`) covering the target hostname.
5. **Required environment variables:**
   - Credentials: `ALIBABA_CLOUD_ACCESS_KEY_ID`, `ALIBABA_CLOUD_ACCESS_KEY_SECRET` (plus optional `ALIBABA_CLOUD_SECURITY_TOKEN`, `ALIBABA_CLOUD_ACCOUNT_ID`)
   - State encryption: `ALCHEMY_STATE_PASSPHRASE`
   - Network & DNS: `ALIYUN_DNS_ZONE`, `ALIYUN_ZONE_ID` (defaults to `cn-hongkong-b`)
   - Compute & TLS: `FC_ROLE_ARN`, `FC_CODE_BUCKET`, `FC_CODE_KEY`, `FC_CODE_SHA256`, optional `FC_CODE_CRC64`, `FC_CERTIFICATE`, `FC_PRIVATE_KEY`
   - Application & DB secrets: `RDS_PASSWORD`, `APP_SECRET`, `CRON_SECRET`, `OSS_ACCESS_KEY_ID`, `OSS_ACCESS_KEY_SECRET`
   - Teardown safety: `RDS_DELETION_PROTECTION` (defaults to `true`; apply `false` before destroying)

## Plan and deploy

```bash
pnpm exec alchemy plan examples/fullstack/alchemy.run.ts --stage staging
pnpm exec alchemy deploy examples/fullstack/alchemy.run.ts --stage staging
```
