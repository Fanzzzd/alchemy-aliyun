# alchemy-aliyun

## 0.1.0

Initial release of the Alibaba Cloud (Aliyun) provider for Alchemy v2 and Effect v4:

- Native `ACS3-HMAC-SHA256` and `OSS4-HMAC-SHA256` request signers with zero Alibaba Cloud SDK dependencies
- On-demand RAM / STS credential resolution (`Aliyun.providers()`, `AliyunAuth`, `AliyunEnvironment`)
- Encrypted OSS `StateStore` (`Aliyun.state()`) with create-only mutex locking, ETag concurrency checks, and preflight verification
- `OSS.Bucket`, `VPC.Vpc`, `VPC.VSwitch`, `VPC.SecurityGroup`, `RDS.ServerlessPostgres`, `FC.Function`, `FC.Trigger`, `FC.CustomDomain`, `DNS.Record`, `DNS.RecordSet`, and `DNS.Adapter`
