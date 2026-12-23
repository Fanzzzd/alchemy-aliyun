<!-- Written by scripts/services-doc.mjs. Do not edit: `pnpm run docs:services` -->

# Services

44 resources and 25 runtime bindings of 12 services. The versions, hosts and permissions are those of the official API metadata, and the quality gates compare every request of the package with them. `pnpm run check:docs` fails when this file is out of date.

| Service | Name | API | Resources | Bindings |
| --- | --- | --- | --- | --- |
| [`RAM`](#ram) | Resource Access Management | `ram` 2015-05-01, `sts` 2015-04-01 | 9 | 0 |
| [`OSS`](#oss) | Object Storage Service | `oss` 2019-05-17 | 4 | 9 |
| [`VPC`](#vpc) | Virtual Private Cloud | `vpc` 2016-04-28, `ecs` 2014-05-26 | 8 | 0 |
| [`RDS`](#rds) | ApsaraDB RDS | `rds` 2014-08-15 | 1 | 0 |
| [`KVStore`](#kvstore) | Tair and Redis (ApsaraDB) | `kvstore` 2015-01-01 | 1 | 0 |
| [`FC`](#fc) | Function Compute 3.0 | `fc` 2023-03-30 | 6 | 1 |
| [`DNS`](#dns) | Alibaba Cloud DNS | `alidns` 2015-01-09 | 3 | 2 |
| [`KMS`](#kms) | Key Management Service and Secrets Manager | `kms` 2016-01-20 | 3 | 5 |
| [`MNS`](#mns) | Message Service | `mns` 2015-06-06 | 3 | 5 |
| [`SLS`](#sls) | Log Service | `sls` 0.6.0 | 3 | 2 |
| [`CR`](#cr) | Container Registry Enterprise Edition | `cr` 2018-12-01 | 2 | 1 |
| [`CAS`](#cas) | Certificate Management Service | `cas` 2020-04-07 | 1 | 0 |

How to read the tables:

- `{region}`, `{account}` and other names in braces stand for your values, and `{target}` for the name or ID of what a binding is bound to.
- A binding whose target does not say where it is, such as `{ bucketName: "uploads" }`, grants the same on `*` in place of the region and the account. Only a DNS binding grants on the domain in the account that deploys, and refuses a target that is not one domain.
- **Checked on** is what the API metadata lists. An action with `*` there has to be allowed on `*`, because the metadata names no narrower resource.
- A deployment that creates functions also needs `ram:PassRole` on the role of each function, and on the role of each `OSS.BucketEventSource`.
- The state store in OSS needs `oss:GetObject`, `oss:PutObject` and `oss:DeleteObject` on the objects of its bucket, and `oss:ListObjects` on the bucket. `autoBootstrap` and `stateLifecycle` also need `oss:GetBucketInfo` and the operations of `OSS.Bucket` that create, protect and delete a bucket.

## RAM

Resource Access Management, from `alchemy-aliyun/RAM`.

| API | Version | Host | Signature |
| --- | --- | --- | --- |
| `ram` | `2015-05-01` | `ram.aliyuncs.com` | `ACS3-HMAC-SHA256` |
| `sts` | `2015-04-01` | `sts.{region}.aliyuncs.com` | `ACS3-HMAC-SHA256` |

| Resource | What it is |
| --- | --- |
| `RAM.AccessKey` | A long-lived access key of a RAM user. |
| `RAM.Group` | A RAM user group. |
| `RAM.GroupMembership` | Makes a `User` a member of a `Group`. |
| `RAM.GroupPolicyAttachment` | Attaches a policy to a `Group`. |
| `RAM.Policy` | A custom RAM policy. |
| `RAM.Role` | A RAM role. |
| `RAM.RolePolicyAttachment` | Attaches a policy to a `Role`. |
| `RAM.User` | A RAM user without console login. |
| `RAM.UserPolicyAttachment` | Attaches a policy to a `User`. |

Operations of a deployment, and the permission each one needs:

| Operation | RAM action | Checked on |
| --- | --- | --- |
| AddUserToGroup | `ram:AddUserToGroup` | `acs:ram:*:{account}:group/{GroupName}` and `acs:ram:*:{account}:user/{UserName}` |
| AttachPolicyToGroup | `ram:AttachPolicyToGroup` | `acs:ram:*:{account}:group/{GroupName}` and `acs:ram:*:{account}:policy/{PolicyName}` or `acs:ram:*:system:policy/{PolicyName}` |
| AttachPolicyToRole | `ram:AttachPolicyToRole` | `acs:ram:*:{account}:role/{RoleName}` and `acs:ram:*:{account}:policy/{PolicyName}` or `acs:ram:*:system:policy/{PolicyName}` |
| AttachPolicyToUser | `ram:AttachPolicyToUser` | `acs:ram:*:{account}:user/{UserName}` and `acs:ram:*:{account}:policy/{PolicyName}` or `acs:ram:*:system:policy/{PolicyName}` |
| CreateAccessKey | `ram:CreateAccessKey` | `acs:ram:*:{account}:user/{UserName}` |
| CreateGroup | `ram:CreateGroup` | `acs:ram:*:{account}:group/*` |
| CreatePolicy | `ram:CreatePolicy` | `acs:ram:*:{account}:policy/{PolicyName}` |
| CreatePolicyVersion | `ram:CreatePolicyVersion` | `acs:ram:*:{account}:policy/{PolicyName}` |
| CreateRole | `ram:CreateRole` | `acs:ram:*:{account}:role/{RoleName}` |
| CreateUser | `ram:CreateUser` | `acs:ram:*:{account}:user/*` |
| DeleteAccessKey | `ram:DeleteAccessKey` | `acs:ram:*:{account}:user/{UserName}` |
| DeleteGroup | `ram:DeleteGroup` | `acs:ram:*:{account}:group/{GroupName}` |
| DeletePolicy | `ram:DeletePolicy` | `acs:ram:*:{account}:policy/{PolicyName}` |
| DeletePolicyVersion | `ram:DeletePolicyVersion` | `acs:ram:*:{account}:policy/{PolicyName}` |
| DeleteRole | `ram:DeleteRole` | `acs:ram:*:{account}:role/{RoleName}` |
| DeleteUser | `ram:DeleteUser` | `acs:ram:*:{account}:user/{UserName}` |
| DetachPolicyFromGroup | `ram:DetachPolicyFromGroup` | `acs:ram:*:{account}:group/{GroupName}` and `acs:ram:*:{account}:policy/{PolicyName}` or `acs:ram:*:system:policy/{PolicyName}` |
| DetachPolicyFromRole | `ram:DetachPolicyFromRole` | `acs:ram:*:{account}:role/{RoleName}` and `acs:ram:*:{account}:policy/{PolicyName}` or `acs:ram:*:system:policy/{PolicyName}` |
| DetachPolicyFromUser | `ram:DetachPolicyFromUser` | `acs:ram:*:{account}:user/{UserName}` and `acs:ram:*:{account}:policy/{PolicyName}` or `acs:ram:*:system:policy/{PolicyName}` |
| GetGroup | `ram:GetGroup` | `acs:ram:*:{account}:group/{GroupName}` |
| GetPolicy | `ram:GetPolicy` | `acs:ram:*:{account}:policy/{PolicyName}` or `acs:ram:*:system:policy/{PolicyName}` |
| GetRole | `ram:GetRole` | `acs:ram:*:{account}:role/{RoleName}` |
| GetUser | `ram:GetUser` | `acs:ram:*:{account}:user/{UserName}` |
| ListAccessKeys | `ram:ListAccessKeys` | `acs:ram:*:{account}:user/{UserName}` |
| ListEntitiesForPolicy | `ram:ListEntitiesForPolicy` | `acs:ram:*:{account}:policy/{PolicyName}` or `acs:ram:*:system:policy/{PolicyName}` |
| ListGroupsForUser | `ram:ListGroupsForUser` | `acs:ram:*:{account}:user/{UserName}` |
| ListPolicies | `ram:ListPolicies` | `acs:ram:*:{account}:policy/*` |
| ListPoliciesForGroup | `ram:ListPoliciesForGroup` | `acs:ram:*:{account}:group/{GroupName}` |
| ListPoliciesForRole | `ram:ListPoliciesForRole` | `acs:ram:*:{account}:role/{RoleName}` |
| ListPoliciesForUser | `ram:ListPoliciesForUser` | `acs:ram:*:{account}:user/{UserName}` |
| ListPolicyVersions | `ram:ListPolicyVersions` | `acs:ram:*:{account}:policy/{PolicyName}` or `acs:ram:*:system:policy/{PolicyName}` |
| RemoveUserFromGroup | `ram:RemoveUserFromGroup` | `acs:ram:*:{account}:group/{GroupName}` and `acs:ram:*:{account}:user/{UserName}` |
| UpdateAccessKey | `ram:UpdateAccessKey` | `acs:ram:*:{account}:user/{UserName}` |
| UpdateGroup | `ram:UpdateGroup` | `acs:ram:*:{account}:group/{GroupName}` |
| UpdatePolicyDescription | `ram:UpdatePolicyDescription` | `acs:ram:*:{account}:policy/{PolicyName}` |
| UpdateRole | `ram:UpdateRole` | `acs:ram:*:{account}:role/{RoleName}` |
| UpdateUser | `ram:UpdateUser` | `acs:ram:*:{account}:user/{UserName}` |
| GetCallerIdentity | `sts:GetCallerIdentity` | `*` |

## OSS

Object Storage Service, from `alchemy-aliyun/OSS`.

| API | Version | Host | Signature |
| --- | --- | --- | --- |
| `oss` | `2019-05-17` | `{bucket}.oss-{region}.aliyuncs.com` | `OSS4-HMAC-SHA256` |

| Resource | What it is |
| --- | --- |
| `OSS.Bucket` | A bucket of Object Storage Service. |
| `OSS.BucketEventSource` | Call a function when something happens to the objects of a bucket. |
| `OSS.BucketObject` | One object in a bucket, such as a config file or a static asset. |
| `OSS.BucketPolicy` | The access policy of a bucket. |

| Runtime binding | What it does | What it grants |
| --- | --- | --- |
| `OSS.CopyObject` | Copy objects between two buckets of one region without downloading them. | `oss:GetObject` on `acs:oss:*:*:{target}/*`, `oss:PutObject` on `acs:oss:*:*:{target}/*`; with `versioned: true` also `oss:GetObjectVersion` on `acs:oss:*:*:{target}/*` |
| `OSS.DeleteObject` | Delete an object. | `oss:DeleteObject` on `acs:oss:*:*:{target}/*`; with `versioned: true` also `oss:DeleteObjectVersion` on `acs:oss:*:*:{target}/*` |
| `OSS.DeleteObjects` | Delete many objects. | `oss:DeleteObject` on `acs:oss:*:*:{target}/*` |
| `OSS.GetObject` | Read objects of a bucket. | `oss:GetObject` on `acs:oss:*:*:{target}/*`; with `includeListObjects: true` also `oss:ListObjects` on `acs:oss:*:*:{target}`; with `versioned: true` also `oss:GetObjectVersion` on `acs:oss:*:*:{target}/*` |
| `OSS.HeadObject` | Read an object's size, type and metadata without its body. | `oss:GetObject` on `acs:oss:*:*:{target}/*`; with `includeListObjects: true` also `oss:ListObjects` on `acs:oss:*:*:{target}`; with `versioned: true` also `oss:GetObjectVersion` on `acs:oss:*:*:{target}/*` |
| `OSS.ListObjectsV2` | List one page of a bucket's keys. | `oss:ListObjects` on `acs:oss:*:*:{target}` |
| `OSS.PresignGetObject` | Create download URLs that work without credentials. | `oss:GetObject` on `acs:oss:*:*:{target}/*`; with `versioned: true` also `oss:GetObjectVersion` on `acs:oss:*:*:{target}/*` |
| `OSS.PresignPutObject` | Create upload URLs that work without credentials. | `oss:PutObject` on `acs:oss:*:*:{target}/*` |
| `OSS.PutObject` | Store objects in a bucket. | `oss:PutObject` on `acs:oss:*:*:{target}/*` |

Operations of a deployment, and the permission each one needs:

| Operation | RAM action | Checked on |
| --- | --- | --- |
| DeleteBucket | `oss:DeleteBucket` | `acs:oss:*:{account}:{BucketName}` |
| DeleteBucketCors | `oss:DeleteBucketCors` | `acs:oss:*:{account}:{BucketName}` |
| DeleteBucketLifecycle | `oss:DeleteBucketLifecycle` | `acs:oss:*:{account}:{BucketName}` |
| DeleteBucketPolicy | `oss:DeleteBucketPolicy` | `acs:oss:*:{account}:{BucketName}` |
| DeleteBucketTagging | `oss:DeleteBucketTagging` | `acs:oss:*:{account}:{BucketName}` |
| DeleteObject | `oss:DeleteObject` | `acs:oss:*:{account}:{BucketName}/{ObjectName}` |
| GetBucketCors | `oss:GetBucketCors` | `acs:oss:*:{account}:{BucketName}` |
| GetBucketInfo | `oss:GetBucketInfo` | `acs:oss:*:{account}:{BucketName}` |
| GetBucketLifecycle | `oss:GetBucketLifecycle` | `acs:oss:*:{account}:{BucketName}` |
| GetBucketPolicy | `oss:GetBucketPolicy` | `acs:oss:*:{account}:{BucketName}` |
| GetBucketPublicAccessBlock | `oss:GetBucketPublicAccessBlock` | `acs:oss:*:{account}:{BucketName}` |
| GetBucketTagging | `oss:GetBucketTagging` | `acs:oss:*:{account}:{BucketName}` |
| HeadObject | `oss:GetObject` | `acs:oss:*:{account}:{BucketName}/{ObjectName}` |
| ListObjectsV2 | `oss:ListObjects` | `acs:oss:*:{account}:{BucketName}` |
| PutBucket | `oss:PutBucket` | `acs:oss:*:{account}:{BucketName}` |
| PutBucket | `oss:PutBucketAcl` | `acs:oss:*:{account}:{BucketName}` |
| PutBucketAcl | `oss:PutBucketAcl` | `acs:oss:*:{account}:{BucketName}` |
| PutBucketCors | `oss:PutBucketCors` | `acs:oss:*:{account}:{BucketName}` |
| PutBucketEncryption | `oss:PutBucketEncryption` | `acs:oss:*:{account}:{BucketName}` |
| PutBucketLifecycle | `oss:PutBucketLifecycle` | `acs:oss:*:{account}:{BucketName}` |
| PutBucketPolicy | `oss:PutBucketPolicy` | `acs:oss:*:{account}:{BucketName}` |
| PutBucketPublicAccessBlock | `oss:PutBucketPublicAccessBlock` | `acs:oss:*:{account}:{BucketName}` |
| PutBucketTagging | `oss:PutBucketTagging` | `acs:oss:*:{account}:{BucketName}` |
| PutObject | `oss:PutObject` | `acs:oss:*:{account}:{BucketName}/{ObjectName}` |

## VPC

Virtual Private Cloud, from `alchemy-aliyun/VPC`.

| API | Version | Host | Signature |
| --- | --- | --- | --- |
| `vpc` | `2016-04-28` | `vpc.{region}.aliyuncs.com` | `ACS3-HMAC-SHA256` |
| `ecs` | `2014-05-26` | `ecs.{region}.aliyuncs.com` | `ACS3-HMAC-SHA256` |

| Resource | What it is |
| --- | --- |
| `VPC.Eip` | An elastic IP address, billed by use. |
| `VPC.NatGateway` | An enhanced NAT gateway, billed by use. |
| `VPC.RouteEntry` | A route of a VPC. |
| `VPC.RouteTable` | A custom route table for some switches of a VPC. |
| `VPC.SecurityGroup` | A security group of a VPC. |
| `VPC.SnatEntry` | Lets a switch or a range of private addresses reach what is outside its VPC through a NAT gateway. |
| `VPC.VSwitch` | A range of addresses of a VPC in one zone. |
| `VPC.Vpc` | A virtual private cloud, the network of everything else here. |

Operations of a deployment, and the permission each one needs:

| Operation | RAM action | Checked on |
| --- | --- | --- |
| AllocateEipAddress | `vpc:AllocateEipAddress` | `acs:vpc:{region}:{account}:eip/*` |
| AssociateEipAddress | `vpc:AssociateEipAddress` | `acs:vpc:{region}:{account}:eip/{AllocationId}` and `acs:vpc:{region}:{account}:natgateway/{InstanceId}` |
| AssociateRouteTable | `vpc:AssociateRouteTable` | `acs:vpc:{region}:{account}:vswitch/{VSwitchId}` |
| CreateNatGateway | `vpc:CreateNatGateway` | `acs:vpc:{region}:{account}:natgateway/*` |
| CreateRouteEntry | `vpc:CreateRouteEntry` | `acs:vpc:{region}:{account}:routetable/{RouteTableId}` |
| CreateRouteTable | `vpc:CreateRouteTable` | `acs:vpc:{region}:{account}:routetable/*` |
| CreateSnatEntry | `vpc:CreateSnatEntry` | `acs:vpc:{region}:{account}:snattable/*` |
| CreateVSwitch | `vpc:CreateVSwitch` | `acs:vpc:{region}:{account}:vpc/{VpcId}` and `acs:vpc:{region}:{account}:vswitch/*` |
| CreateVpc | `vpc:CreateVpc` | `acs:vpc:{region}:{account}:vpc/*` |
| DeleteNatGateway | `vpc:DeleteNatGateway` | `acs:vpc:{region}:{account}:natgateway/{NatGatewayId}` |
| DeleteRouteEntry | `vpc:DeleteRouteEntry` | `acs:vpc:{region}:{account}:routetable/{RouteTableId}` |
| DeleteRouteTable | `vpc:DeleteRouteTable` | `acs:vpc:{region}:{account}:routetable/{RouteTableId}` |
| DeleteSnatEntry | `vpc:DeleteSnatEntry` | `acs:vpc:{region}:{account}:snattable/{SnatTableId}` |
| DeleteVSwitch | `vpc:DeleteVSwitch` | `acs:vpc:{region}:{account}:vswitch/{VSwitchId}` |
| DeleteVpc | `vpc:DeleteVpc` | `acs:vpc:{region}:{account}:vpc/{VpcId}` |
| DescribeEipAddresses | `vpc:DescribeEipAddresses` | `acs:vpc:{region}:{account}:eip/*` |
| DescribeNatGateways | `vpc:DescribeNatGateways` | `acs:vpc:{region}:{account}:natgateway/*` |
| DescribeRouteEntryList | `vpc:DescribeRouteEntryList` | `acs:vpc:{region}:{account}:routetable/{RouteTableId}` |
| DescribeRouteTableList | `vpc:DescribeRouteTableList` | `acs:vpc:{region}:{account}:routetable/*` |
| DescribeSnatTableEntries | `vpc:DescribeSnatTableEntries` | `acs:vpc:{region}:{account}:snattable/{SnatTableId}` |
| DescribeVSwitches | `vpc:DescribeVSwitches` | `acs:vpc:{region}:{account}:vswitch/*` |
| DescribeVpcs | `vpc:DescribeVpcs` | `acs:vpc:{region}:{account}:vpc/{VpcId}` |
| ModifyEipAddressAttribute | `vpc:ModifyEipAddressAttribute` | `acs:vpc:{region}:{account}:eip/{AllocationId}` |
| ModifyNatGatewayAttribute | `vpc:ModifyNatGatewayAttribute` | `acs:vpc:{region}:{account}:natgateway/{NatGatewayId}` |
| ModifyRouteEntry | `vpc:ModifyRouteEntry` | `acs:vpc:{region}:{account}:routetable/{RouteTableId}` |
| ModifyRouteTableAttributes | `vpc:ModifyRouteTableAttributes` | `acs:vpc:{region}:{account}:routetable/{RouteTableId}` |
| ModifySnatEntry | `vpc:ModifySnatEntry` | `acs:vpc:{region}:{account}:snattable/{SnatTableId}` |
| ModifyVSwitchAttribute | `vpc:ModifyVSwitchAttribute` | `acs:vpc:{region}:{account}:vswitch/{VSwitchId}` |
| ModifyVpcAttribute | `vpc:ModifyVpcAttribute` | `acs:vpc:{region}:{account}:vpc/{VpcId}` |
| ReleaseEipAddress | `vpc:ReleaseEipAddress` | `acs:vpc:{region}:{account}:eip/{AllocationId}` |
| UnassociateEipAddress | `vpc:UnassociateEipAddress` | `acs:vpc:{region}:{account}:eip/{AllocationId}` |
| UnassociateRouteTable | `vpc:UnassociateRouteTable` | `acs:vpc:{region}:{account}:vswitch/{VSwitchId}` |
| AuthorizeSecurityGroup | `ecs:AuthorizeSecurityGroup` | `*` |
| CreateSecurityGroup | `ecs:CreateSecurityGroup` | `acs:ecs:{region}:{account}:securitygroup/*` and `acs:vpc:{region}:{account}:vpc/{VpcId}` |
| DeleteSecurityGroup | `ecs:DeleteSecurityGroup` | `acs:ecs:{region}:{account}:securitygroup/{SecurityGroupId}` |
| DescribeSecurityGroupAttribute | `ecs:DescribeSecurityGroupAttribute` | `acs:ecs:{region}:{account}:securitygroup/{SecurityGroupId}` |
| DescribeSecurityGroups | `ecs:DescribeSecurityGroups` | `acs:ecs:{region}:{account}:securitygroup/*` |
| ModifySecurityGroupAttribute | `ecs:ModifySecurityGroupAttribute` | `acs:ecs:{region}:{account}:securitygroup/{SecurityGroupId}` |
| RevokeSecurityGroup | `ecs:RevokeSecurityGroup` | `acs:ecs:{region}:{account}:securitygroup/{SecurityGroupId}` |

## RDS

ApsaraDB RDS, from `alchemy-aliyun/RDS`.

| API | Version | Host | Signature |
| --- | --- | --- | --- |
| `rds` | `2014-08-15` | `rds.aliyuncs.com`, `rds.{region}.aliyuncs.com` | `ACS3-HMAC-SHA256` |

| Resource | What it is |
| --- | --- |
| `RDS.ServerlessPostgres` | A serverless PostgreSQL instance of ApsaraDB RDS, with an account that owns a database. |

Operations of a deployment, and the permission each one needs:

| Operation | RAM action | Checked on |
| --- | --- | --- |
| CreateAccount | `rds:CreateAccount` | `acs:rds:{region}:{account}:dbinstance/{DBInstanceId}` |
| CreateDBInstance | `rds:CreateDBInstance` | `*` |
| CreateDatabase | `rds:CreateDatabase` | `acs:rds:{region}:{account}:dbinstance/{DBInstanceId}` |
| DeleteDBInstance | `rds:DeleteDBInstance` | `acs:rds:{region}:{account}:dbinstance/{DBInstanceId}` |
| DescribeAccounts | `rds:DescribeAccounts` | `acs:rds:{region}:{account}:dbinstance/{DBInstanceId}` |
| DescribeDBInstanceAttribute | `rds:DescribeDBInstanceAttribute` | `acs:rds:{region}:{account}:dbinstance/{DBInstanceId}` |
| DescribeDBInstanceSSL | `rds:DescribeDBInstanceSSL` | `acs:rds:{region}:{account}:dbinstance/{DBInstanceId}` |
| DescribeDBProxy | `rds:DescribeDBProxy` | `acs:rds:{region}:{account}:dbinstance/{DBInstanceId}` |
| DescribeDatabases | `rds:DescribeDatabases` | `acs:rds:{region}:{account}:dbinstance/{DBInstanceId}` |
| GetDbProxyInstanceSsl | `rds:GetDbProxyInstanceSsl` | `acs:rds:{region}:{account}:dbinstance/{DbInstanceId}` |
| GrantAccountPrivilege | `rds:GrantAccountPrivilege` | `acs:rds:{region}:{account}:dbinstance/{DBInstanceId}` |
| ModifyDBInstanceDeletionProtection | `rds:ModifyDBInstanceDeletionProtection` | `acs:rds:{region}:{account}:dbinstance/{DBInstanceId}` |
| ModifyDBInstanceSSL | `rds:ModifyDBInstanceSSL` | `acs:rds:{region}:{account}:dbinstance/{DBInstanceId}` |
| ModifyDBInstanceSpec | `rds:ModifyDBInstanceSpec` | `acs:rds:{region}:{account}:dbinstance/{DBInstanceId}` |
| ModifyDbProxyInstanceSsl | `rds:ModifyDbProxyInstanceSsl` | `acs:rds:{region}:{account}:dbinstance/{DbInstanceId}` |
| ModifySecurityIps | `rds:ModifySecurityIps` | `acs:rds:{region}:{account}:dbinstance/{DBInstanceId}` |
| ResetAccountPassword | `rds:ResetAccountPassword` | `acs:rds:{region}:{account}:dbinstance/{DBInstanceId}` |

## KVStore

Tair and Redis (ApsaraDB), from `alchemy-aliyun/KVStore`.

| API | Version | Host | Signature |
| --- | --- | --- | --- |
| `kvstore` | `2015-01-01` | `r-kvstore.{region}.aliyuncs.com` | `ACS3-HMAC-SHA256` |

| Resource | What it is |
| --- | --- |
| `KVStore.Instance` | A Redis-compatible Tair instance, billed by use and only reachable from its VPC. |

Operations of a deployment, and the permission each one needs:

| Operation | RAM action | Checked on |
| --- | --- | --- |
| CreateInstance | `kvstore:CreateInstance` | `acs:kvstore:{region}:{account}:instance/*` |
| DeleteInstance | `kvstore:DeleteInstance` | `acs:kvstore:{region}:{account}:instance/{InstanceId}` |
| DescribeInstanceAttribute | `kvstore:DescribeInstanceAttribute` | `acs:kvstore:{region}:{account}:instance/{InstanceId}` |
| DescribeInstanceSSL | `kvstore:DescribeInstanceSSL` | `acs:kvstore:{region}:{account}:instance/{InstanceId}` |
| DescribeInstances | `kvstore:DescribeInstances` | `acs:kvstore:{region}:{account}:instance/*` |
| DescribeSecurityIps | `kvstore:DescribeSecurityIps` | `acs:kvstore:{region}:{account}:instance/{InstanceId}` |
| ModifyInstanceAttribute | `kvstore:ModifyInstanceAttribute` | `acs:kvstore:{region}:{account}:instance/{InstanceId}` |
| ModifyInstanceSSL | `kvstore:ModifyInstanceSSL` | `acs:kvstore:{region}:{account}:instance/{InstanceId}` |
| ModifyInstanceSpec | `kvstore:ModifyInstanceSpec` | `acs:kvstore:{region}:{account}:instance/{InstanceId}` |
| ModifySecurityIps | `kvstore:ModifySecurityIps` | `acs:kvstore:{region}:{account}:instance/{InstanceId}` |
| ResetAccountPassword | `kvstore:ResetAccountPassword` | `acs:kvstore:{region}:{account}:instance/{InstanceId}` |

## FC

Function Compute 3.0, from `alchemy-aliyun/FC`.

| API | Version | Host | Signature |
| --- | --- | --- | --- |
| `fc` | `2023-03-30` | `{account}.{region}.fc.aliyuncs.com` | `ACS3-HMAC-SHA256` |

| Resource | What it is |
| --- | --- |
| `FC.Alias` | A name for a published version of a function. |
| `FC.AsyncInvokeConfig` | How Function Compute handles asynchronous invocations of a function. |
| `FC.ConcurrencyConfig` | Reserves concurrency for a function, so other functions cannot use it up. |
| `FC.CustomDomain` | A domain of your own in front of functions, with its routes and its certificate. |
| `FC.Function` | A function of Function Compute 3.0. |
| `FC.Trigger` | An HTTP address or a schedule that invokes a function. |

| Runtime binding | What it does | What it grants |
| --- | --- | --- |
| `FC.InvokeFunction` | Call another function. | `fc:InvokeFunction` on `acs:fc:{region}:{account}:functions/{target}` |

Operations of a deployment, and the permission each one needs:

| Operation | RAM action | Checked on |
| --- | --- | --- |
| CreateAlias | `fc:CreateAlias` | `*` |
| CreateCustomDomain | `fc:CreateCustomDomain` | `*` |
| CreateFunction | `fc:CreateFunction` | `*` |
| CreateTrigger | `fc:CreateTrigger` | `*` |
| DeleteAlias | `fc:DeleteAlias` | `*` |
| DeleteAsyncInvokeConfig | `fc:DeleteFunctionAsyncInvokeConfig` | `*` |
| DeleteConcurrencyConfig | `fc:DeleteConcurrencyConfig` | `*` |
| DeleteCustomDomain | `fc:DeleteCustomDomain` | `acs:fc:{region}:{account}:custom-domains/{domainName}` |
| DeleteFunction | `fc:DeleteFunction` | `*` |
| DeleteTrigger | `fc:DeleteTrigger` | `*` |
| GetAlias | `fc:GetAlias` | `*` |
| GetAsyncInvokeConfig | `fc:GetFunctionAsyncInvokeConfig` | `*` |
| GetConcurrencyConfig | `fc:GetConcurrencyConfig` | `*` |
| GetCustomDomain | `fc:GetCustomDomain` | `*` |
| GetFunction | `fc:GetFunction` | `*` |
| GetTrigger | `fc:GetTrigger` | `*` |
| PutAsyncInvokeConfig | `fc:PutFunctionAsyncInvokeConfig` | `*` |
| PutConcurrencyConfig | `fc:PutConcurrencyConfig` | `*` |
| TagResources | `fc:TagResources` | `*` |
| UntagResources | `fc:UntagResources` | `*` |
| UpdateAlias | `fc:UpdateAlias` | `*` |
| UpdateCustomDomain | `fc:UpdateCustomDomain` | `*` |
| UpdateFunction | `fc:UpdateFunction` | `*` |
| UpdateTrigger | `fc:UpdateTrigger` | `*` |

## DNS

Alibaba Cloud DNS, from `alchemy-aliyun/DNS`.

| API | Version | Host | Signature |
| --- | --- | --- | --- |
| `alidns` | `2015-01-09` | `alidns.aliyuncs.com` | `ACS3-HMAC-SHA256` |

| Resource | What it is |
| --- | --- |
| `DNS.Domain` | A domain that Alibaba Cloud DNS answers for. |
| `DNS.Record` | One record of a domain in Alibaba Cloud DNS. |
| `DNS.RecordSet` | Several records that change together. |

| Runtime binding | What it does | What it grants |
| --- | --- | --- |
| `DNS.AddDomainRecord` | Add a record to a domain. | `alidns:AddDomainRecord` on `acs:alidns::{account}:domain/{target}` |
| `DNS.DescribeDomainRecords` | List the records of a domain. | `alidns:DescribeDomainRecords` on `acs:alidns::{account}:domain/{target}` |

Operations of a deployment, and the permission each one needs:

| Operation | RAM action | Checked on |
| --- | --- | --- |
| AddDomain | `alidns:AddDomain` | `*` |
| AddDomainRecord | `alidns:AddDomainRecord` | `acs:alidns::{account}:domain/{DomainName}` |
| DeleteDomain | `alidns:DeleteDomain` | `acs:alidns::{account}:domain/{DomainName}` |
| DeleteDomainRecord | `alidns:DeleteDomainRecord` | `acs:alidns::{account}:domain/{DomainName}` |
| DescribeDomainInfo | `alidns:DescribeDomainInfo` | `*` |
| DescribeDomainRecordInfo | `alidns:DescribeDomainRecordInfo` | `acs:alidns::{account}:domain/{DomainName}` |
| DescribeDomainRecords | `alidns:DescribeDomainRecords` | `acs:alidns::{account}:domain/{DomainName}` |
| DescribeDomains | `alidns:DescribeDomains` | `*` |
| UpdateDomainRecord | `alidns:UpdateDomainRecord` | `acs:alidns::{account}:domain/{DomainName}` |

## KMS

Key Management Service and Secrets Manager, from `alchemy-aliyun/KMS`.

| API | Version | Host | Signature |
| --- | --- | --- | --- |
| `kms` | `2016-01-20` | `kms.{region}.aliyuncs.com` | `ACS3-HMAC-SHA256` |

| Resource | What it is |
| --- | --- |
| `KMS.Alias` | A readable name for a `Key`, which can move to another key without a change to its users. |
| `KMS.Key` | A key of Key Management Service. |
| `KMS.Secret` | A secret of KMS Secrets Manager. |

| Runtime binding | What it does | What it grants |
| --- | --- | --- |
| `KMS.Decrypt` | Decrypt what a key encrypted. | `kms:Decrypt` on `acs:kms:{region}:{account}:key/{target}` |
| `KMS.Encrypt` | Encrypt a few bytes with a key. | `kms:Encrypt` on `acs:kms:{region}:{account}:key/{target}` |
| `KMS.GenerateDataKey` | Get a new key to encrypt data of any size with. | `kms:GenerateDataKey` on `acs:kms:{region}:{account}:key/{target}` |
| `KMS.GetSecretValue` | Read a secret. | `kms:GetSecretValue` on `acs:kms:{region}:{account}:secret/{target}`; with a key of its own also `kms:Decrypt` on `acs:kms:{region}:{account}:key/{encryptionKeyId}` |
| `KMS.PutSecretValue` | Write a new version of a secret, for example to rotate a password. | `kms:PutSecretValue` on `acs:kms:{region}:{account}:secret/{target}`; with a key of its own also `kms:GenerateDataKey` on `acs:kms:{region}:{account}:key/{encryptionKeyId}` |

Operations of a deployment, and the permission each one needs:

| Operation | RAM action | Checked on |
| --- | --- | --- |
| CancelKeyDeletion | `kms:CancelKeyDeletion` | `acs:kms:{region}:{account}:key/{KeyId}` |
| CreateAlias | `kms:CreateAlias` | `*` |
| CreateKey | `kms:CreateKey` | `*` |
| CreateSecret | `kms:CreateSecret` | `*` |
| DeleteAlias | `kms:DeleteAlias` | `acs:kms:{region}:{account}:alias/{AliasName}` and `acs:kms:{region}:{account}:key/{KeyId}` |
| DeleteSecret | `kms:DeleteSecret` | `acs:kms:{region}:{account}:secret/{SecretName}` |
| DescribeKey | `kms:DescribeKey` | `acs:kms:{region}:{account}:key/{KeyId}` |
| DescribeSecret | `kms:DescribeSecret` | `acs:kms:{region}:{account}:secret/{SecretName}` |
| DisableKey | `kms:DisableKey` | `acs:kms:{region}:{account}:key/{KeyId}` |
| EnableKey | `kms:EnableKey` | `acs:kms:{region}:{account}:key/{KeyId}` |
| GetSecretValue | `kms:GetSecretValue` | `acs:kms:{region}:{account}:secret/{SecretName}` |
| ListAliases | `kms:ListAliases` | `acs:kms:{region}:{account}:alias/*` |
| ListKeys | `kms:ListKeys` | `acs:kms:{region}:{account}:key/*` |
| ListSecrets | `kms:ListSecrets` | `acs:kms:{region}:{account}:secret/*` |
| PutSecretValue | `kms:PutSecretValue` | `acs:kms:{region}:{account}:secret/{SecretName}` |
| RestoreSecret | `kms:RestoreSecret` | `acs:kms:{region}:{account}:secret/{SecretName}` |
| ScheduleKeyDeletion | `kms:ScheduleKeyDeletion` | `acs:kms:{region}:{account}:key/{KeyId}` |
| UpdateAlias | `kms:UpdateAlias` | `acs:kms:{region}:{account}:alias/{AliasName}` and `acs:kms:{region}:{account}:key/{KeyId}` |
| UpdateKeyDescription | `kms:UpdateKeyDescription` | `acs:kms:{region}:{account}:key/{KeyId}` |
| UpdateSecret | `kms:UpdateSecret` | `acs:kms:{region}:{account}:secret/{SecretName}` |

## MNS

Message Service, from `alchemy-aliyun/MNS`.

| API | Version | Host | Signature |
| --- | --- | --- | --- |
| `mns` | `2015-06-06` | `{account}.mns.{region}.aliyuncs.com`, `{account}.mns.{region}-internal.aliyuncs.com` | `MNS` (HMAC-SHA1) |

| Resource | What it is |
| --- | --- |
| `MNS.Queue` | A queue of Simple Message Queue, formerly MNS. |
| `MNS.Subscription` | Passes the messages of a `Topic` on to a queue or another endpoint. |
| `MNS.Topic` | A topic of Simple Message Queue. |

| Runtime binding | What it does | What it grants |
| --- | --- | --- |
| `MNS.BatchSendMessage` | Send up to 16 messages to a queue in one request. | `mns:SendMessage` on `acs:mns:{region}:{account}:/queues/{target}/messages` |
| `MNS.DeleteMessage` | Delete a received message, which ends its processing. | `mns:DeleteMessage` on `acs:mns:{region}:{account}:/queues/{target}/messages` |
| `MNS.PublishMessage` | Send a message to every subscription of a topic. | `mns:PublishMessage` on `acs:mns:{region}:{account}:/topics/{target}/messages` |
| `MNS.ReceiveMessage` | Receive messages from a queue. | `mns:ReceiveMessage` on `acs:mns:{region}:{account}:/queues/{target}/messages` |
| `MNS.SendMessage` | Send a message to a queue. | `mns:SendMessage` on `acs:mns:{region}:{account}:/queues/{target}/messages` |

Operations of a deployment, and the permission each one needs:

| Operation | RAM action | Checked on |
| --- | --- | --- |
| CreateQueue | `mns:CreateQueue` | `acs:mns:{region}:{account}:/queues/{QueueName}` |
| CreateTopic | `mns:CreateTopic` | `acs:mns:{region}:{account}:/topics/{TopicName}` |
| DeleteQueue | `mns:DeleteQueue` | `acs:mns:{region}:{account}:/queues/{QueueName}` |
| DeleteTopic | `mns:DeleteTopic` | `acs:mns:{region}:{account}:/topics/{TopicName}` |
| GetQueueAttributes | `mns:GetQueueAttributes` | `acs:mns:{region}:{account}:/queues/{QueueName}` |
| GetSubscriptionAttributes | `mns:GetSubscriptionAttributes` | `acs:mns:{region}:{account}:/topics/{TopicName}/subscriptions/{SubscriptionName}` |
| GetTopicAttributes | `mns:GetTopicAttributes` | `acs:mns:{region}:{account}:/topics/{TopicName}` |
| SetQueueAttributes | `mns:SetQueueAttributes` | `acs:mns:{region}:{account}:/queues/{QueueName}` |
| SetSubscriptionAttributes | `mns:SetSubscriptionAttributes` | `acs:mns:{region}:{account}:/topics/{TopicName}/subscriptions/{SubscriptionName}` |
| SetTopicAttributes | `mns:SetTopicAttributes` | `acs:mns:{region}:{account}:/topics/{TopicName}` |
| Subscribe | `mns:Subscribe` | `acs:mns:{region}:{account}:/topics/{TopicName}/subscriptions/{SubscriptionName}` |
| Unsubscribe | `mns:Unsubscribe` | `acs:mns:{region}:{account}:/topics/{TopicName}/subscriptions/{SubscriptionName}` |

## SLS

Log Service, from `alchemy-aliyun/SLS`.

| API | Version | Host | Signature |
| --- | --- | --- | --- |
| `sls` | `0.6.0` | `{region}.log.aliyuncs.com` | `LOG` (HMAC-SHA1) |

| Resource | What it is |
| --- | --- |
| `SLS.Index` | The one index of a `Logstore`. |
| `SLS.Logstore` | Where a `Project` keeps logs of one kind. |
| `SLS.Project` | A project of Simple Log Service, which holds logstores. |

| Runtime binding | What it does | What it grants |
| --- | --- | --- |
| `SLS.GetLogs` | Search the logs of a logstore, which needs an `Aliyun.SLS.Index`. | `log:GetLogStoreLogs` on `acs:log:{region}:{account}:project/{project}/logstore/{target}` |
| `SLS.PutLogs` | Write logs to a logstore. | `log:PostLogStoreLogs` on `acs:log:{region}:{account}:project/{project}/logstore/{target}` |

Operations of a deployment, and the permission each one needs:

| Operation | RAM action | Checked on |
| --- | --- | --- |
| CreateIndex | `log:CreateIndex` | `acs:log:{region}:{account}:project/{projectName}/logstore/{logstoreName}` |
| CreateLogStore | `log:CreateLogStore` | `acs:log:{region}:{account}:project/{projectName}/logstore/{logstoreName}` |
| CreateProject | `log:CreateProject` | `acs:log:{region}:{account}:project/{projectName}` |
| DeleteIndex | `log:DeleteIndex` | `acs:log:{region}:{account}:project/{projectName}/logstore/{logstoreName}` |
| DeleteLogStore | `log:DeleteLogStore` | `acs:log:{region}:{account}:project/{projectName}/logstore/{logstoreName}` |
| DeleteProject | `log:DeleteProject` | `acs:log:{region}:{account}:project/{projectName}` |
| GetIndex | `log:GetIndex` | `acs:log:{region}:{account}:project/{projectName}/logstore/{logstoreName}` |
| GetLogStore | `log:GetLogStore` | `acs:log:{region}:{account}:project/{projectName}/logstore/{logstoreName}` |
| GetProject | `log:GetProject` | `acs:log:{region}:{account}:project/{projectName}` |
| UpdateIndex | `log:UpdateIndex` | `acs:log:{region}:{account}:project/{projectName}/logstore/{logstoreName}` |
| UpdateLogStore | `log:UpdateLogStore` | `acs:log:{region}:{account}:project/{projectName}/logstore/{logstoreName}` |
| UpdateProject | `log:UpdateProject` | `acs:log:{region}:{account}:project/{projectName}` |

## CR

Container Registry Enterprise Edition, from `alchemy-aliyun/CR`.

| API | Version | Host | Signature |
| --- | --- | --- | --- |
| `cr` | `2018-12-01` | `cr.{region}.aliyuncs.com` | `ACS3-HMAC-SHA256` |

| Resource | What it is |
| --- | --- |
| `CR.Namespace` | A namespace of a Container Registry Enterprise Edition instance. |
| `CR.Repository` | An image repository of a Container Registry Enterprise Edition instance. |

| Runtime binding | What it does | What it grants |
| --- | --- | --- |
| `CR.GetAuthorizationToken` | Get a temporary login for the registry of an Enterprise Edition instance. | `cr:GetAuthorizationToken` on `acs:cr:{region}:{account}:instance/{target}` |

Operations of a deployment, and the permission each one needs:

| Operation | RAM action | Checked on |
| --- | --- | --- |
| CreateNamespace | `cr:CreateNamespace` | `acs:cr:{region}:{account}:repository/{InstanceId}` |
| CreateRepository | `cr:CreateRepository` | `acs:cr:{region}:{account}:repository/{InstanceId}/{RepoNamespaceName}` |
| DeleteNamespace | `cr:DeleteNamespace` | `acs:cr:{region}:{account}:repository/{InstanceId}/{NamespaceName}` |
| DeleteRepository | `cr:DeleteRepository` | `acs:cr:{region}:{account}:repository/{InstanceId}/{RepoNamespaceName}/{RepoName}` |
| GetNamespace | `cr:GetNamespace` | `acs:cr:{region}:{account}:repository/{InstanceId}/{NamespaceName}` |
| GetRepository | `cr:GetRepository` | `acs:cr:{region}:{account}:repository/{InstanceId}/{RepoNamespaceName}/{RepoName}` |
| UpdateNamespace | `cr:UpdateNamespace` | `acs:cr:{region}:{account}:repository/{InstanceId}/{NamespaceName}` |
| UpdateRepository | `cr:UpdateRepository` | `acs:cr:{region}:{account}:repository/{InstanceId}/{RepoNamespaceName}/{RepoName}` |

## CAS

Certificate Management Service, from `alchemy-aliyun/CAS`.

| API | Version | Host | Signature |
| --- | --- | --- | --- |
| `cas` | `2020-04-07` | `cas.aliyuncs.com` | `ACS3-HMAC-SHA256` |

| Resource | What it is |
| --- | --- |
| `CAS.Certificate` | A certificate of your own in Certificate Management Service. |

Operations of a deployment, and the permission each one needs:

| Operation | RAM action | Checked on |
| --- | --- | --- |
| DeleteUserCertificate | `yundun-cert:DeleteUserCertificate` | `*` |
| GetUserCertificateDetail | `yundun-cert:GetUserCertificateDetail` | `*` |
| ListUserCertificateOrder | `yundun-cert:ListUserCertificateOrder` | `*` |
| UploadUserCertificate | `yundun-cert:UploadUserCertificate` | `*` |
