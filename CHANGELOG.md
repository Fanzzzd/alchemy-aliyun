# alchemy-aliyun

## Unreleased

44 resources and 25 runtime bindings for 12 services. The files in `.changeset/` have the details.

- **Networks:** `VPC.Eip`, `VPC.NatGateway`, `VPC.SnatEntry`, `VPC.RouteTable` and `VPC.RouteEntry`
- **Tair and Redis:** `KVStore.Instance`
- **DNS:** `DNS.Domain`, and the bindings `DNS.DescribeDomainRecords` and `DNS.AddDomainRecord`
- **Events:** `OSS.BucketEventSource` invokes a function for new objects, with a role that may do nothing else
- **RAM and runtime bindings:** roles, policies, users and groups, and bindings for OSS and Function Compute that grant one operation on one resource
- **More services:** KMS with `Aliyun.Secrets`, Message Service, Log Service, certificates and Container Registry
- **Documentation:** the architecture, a generated inventory of every operation and its RAM permission, and a comparison of the quality gates. The full-stack example uses bindings throughout

## 0.1.0

Initial release of the Alibaba Cloud (Aliyun) provider for Alchemy v2 and Effect v4:

- Native `ACS3-HMAC-SHA256` and `OSS4-HMAC-SHA256` request signers with zero Alibaba Cloud SDK dependencies
- On-demand RAM / STS credential resolution (`Aliyun.providers()`, `AliyunAuth`, `AliyunEnvironment`)
- Encrypted OSS `StateStore` (`Aliyun.state()`) with create-only mutex locking, ETag concurrency checks, and preflight verification
- `OSS.Bucket`, `VPC.Vpc`, `VPC.VSwitch`, `VPC.SecurityGroup`, `RDS.ServerlessPostgres`, `FC.Function`, `FC.Trigger`, `FC.CustomDomain`, `DNS.Record`, `DNS.RecordSet`, and `DNS.Adapter`
