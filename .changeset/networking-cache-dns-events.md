---
"alchemy-aliyun": minor
---

Add NAT gateways and routes, Tair (Redis), domains, and functions for bucket events.

- `VPC.Eip`, `VPC.NatGateway`, `VPC.SnatEntry`, `VPC.RouteTable` and `VPC.RouteEntry`. A gateway takes its addresses as `allocationIds`, and new ones arrive before old ones leave. `forceDelete` deletes a gateway with everything on it, and only the value `true` turns it on.
- `KVStore.Instance`, a Tair or Redis instance inside a VPC with an allow list, TLS and a sealed `connectionString`. It refuses deletion and replacement until `deletionProtection: false` is deployed. New subpath `./KVStore`.
- `DNS.Domain`, which keeps a domain that still has records unless `forceDestroy` is `true`, and the bindings `DNS.DescribeDomainRecords` and `DNS.AddDomainRecord`. Adding a record is not repeated without a clear answer.
- `OSS.BucketEventSource` invokes a function for the events of a bucket. It creates the trigger and a role that OSS assumes, with `fc:InvokeFunction` on that function only.
- Replacements compare the region a resource is in with the region of the new one, so a resource of the same name in another region is created before the old one goes.
- Fixed: a failed check of an `adoptId` left the stack of a `VPC.Vpc`, `VPC.VSwitch`, `VPC.SecurityGroup` or `RDS.ServerlessPostgres` stuck.
- New `docs/services.md` with every operation and its RAM permission. The names of the asynchronous configuration permissions in the README were wrong: they are `fc:PutFunctionAsyncInvokeConfig`, `fc:GetFunctionAsyncInvokeConfig` and `fc:DeleteFunctionAsyncInvokeConfig`.
