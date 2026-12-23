// What Alibaba Cloud documents about the APIs this package calls. The audits and
// the mock account compare requests with these tables, so nothing here may be
// derived from src/. When the package calls a new API, copy its row from the
// official metadata, read for the rows below on 2026-12-22:
//
//   https://api.aliyun.com/meta/v1/products/<Product>/versions/<version>/api-docs.json
//   https://api.aliyun.com/meta/v1/products/<Product>/endpoints.json
//
// The account host of FC is from https://help.aliyun.com/en/functioncompute/fc-endpoints,
// and the permissions of OSS are from the page of each API under
// https://help.aliyun.com/en/oss/developer-reference/ and from the metadata of Oss 2019-05-17.
// Message Service has metadata only for its newer OpenAPI, which cannot send messages. Its
// rows are from the page of each API under
// https://help.aliyun.com/zh/mns/developer-reference/api-mns-2015-06-06-overview, and its
// permissions from https://help.aliyun.com/zh/mns/developer-reference/authorization-information.
// The rows of Log Service are from the metadata of Sls 2020-12-30, whose requests still name
// version 0.6.0: https://help.aliyun.com/zh/sls/developer-reference/request-headers.

/** `{region}` and `{account}` stand for one label. */
export const SERVICES = {
  alidns: { version: "2015-01-09", hosts: ["alidns.aliyuncs.com"] },
  cas: { version: "2020-04-07", hosts: ["cas.aliyuncs.com"] },
  cr: { version: "2018-12-01", hosts: ["cr.{region}.aliyuncs.com"] },
  ecs: { version: "2014-05-26", hosts: ["ecs.{region}.aliyuncs.com"] },
  fc: { version: "2023-03-30", hosts: ["{account}.{region}.fc.aliyuncs.com"] },
  kms: { version: "2016-01-20", hosts: ["kms.{region}.aliyuncs.com"] },
  // The host without a region serves cn-hangzhou, which has none of its own.
  kvstore: { version: "2015-01-01", hosts: ["r-kvstore.{region}.aliyuncs.com"] },
  mns: {
    version: "2015-06-06",
    // The second one is for callers in a VPC of the region.
    hosts: ["{account}.mns.{region}.aliyuncs.com", "{account}.mns.{region}-internal.aliyuncs.com"],
  },
  ram: { version: "2015-05-01", hosts: ["ram.aliyuncs.com"] },
  rds: { version: "2014-08-15", hosts: ["rds.aliyuncs.com", "rds.{region}.aliyuncs.com"] },
  // A request to a project has the name of the project in front.
  sls: { version: "0.6.0", hosts: ["{region}.log.aliyuncs.com"] },
  sts: { version: "2015-04-01", hosts: ["sts.{region}.aliyuncs.com"] },
  vpc: { version: "2016-04-28", hosts: ["vpc.{region}.aliyuncs.com"] },
};
/** OSS signs with OSS4-HMAC-SHA256 and has no API version. */
export const OSS_HOST = "oss-{region}.aliyuncs.com";

/** RPC operations. Each accepts `POST /`, and names itself in `x-acs-action`. */
const RPC = {
  alidns:
    "AddDomain AddDomainRecord DeleteDomain DeleteDomainRecord DescribeDomainInfo DescribeDomainRecordInfo DescribeDomainRecords DescribeDomains UpdateDomainRecord",
  cas: "DeleteUserCertificate GetUserCertificateDetail ListUserCertificateOrder UploadUserCertificate",
  cr: "CreateNamespace CreateRepository DeleteNamespace DeleteRepository GetAuthorizationToken GetNamespace GetRepository UpdateNamespace UpdateRepository",
  ecs: "AuthorizeSecurityGroup CreateSecurityGroup DeleteSecurityGroup DescribeSecurityGroupAttribute DescribeSecurityGroups ModifySecurityGroupAttribute RevokeSecurityGroup",
  kms: "CancelKeyDeletion CreateAlias CreateKey CreateSecret Decrypt DeleteAlias DeleteSecret DescribeKey DescribeSecret DisableKey EnableKey Encrypt GenerateDataKey GetSecretValue ListAliases ListKeys ListSecrets PutSecretValue RestoreSecret ScheduleKeyDeletion UpdateAlias UpdateKeyDescription UpdateSecret",
  kvstore:
    "CreateInstance DeleteInstance DescribeInstanceAttribute DescribeInstanceSSL DescribeInstances DescribeSecurityIps ModifyInstanceAttribute ModifyInstanceSSL ModifyInstanceSpec ModifySecurityIps ResetAccountPassword",
  ram: "AddUserToGroup AttachPolicyToGroup AttachPolicyToRole AttachPolicyToUser CreateAccessKey CreateGroup CreatePolicy CreatePolicyVersion CreateRole CreateUser DeleteAccessKey DeleteGroup DeletePolicy DeletePolicyVersion DeleteRole DeleteUser DetachPolicyFromGroup DetachPolicyFromRole DetachPolicyFromUser GetGroup GetPolicy GetRole GetUser ListAccessKeys ListEntitiesForPolicy ListGroupsForUser ListPolicies ListPoliciesForGroup ListPoliciesForRole ListPoliciesForUser ListPolicyVersions RemoveUserFromGroup UpdateAccessKey UpdateGroup UpdatePolicyDescription UpdateRole UpdateUser",
  rds: "CreateAccount CreateDBInstance CreateDatabase DeleteDBInstance DescribeAccounts DescribeDBInstanceAttribute DescribeDBInstanceSSL DescribeDBProxy DescribeDatabases GetDbProxyInstanceSsl GrantAccountPrivilege ModifyDBInstanceDeletionProtection ModifyDBInstanceSSL ModifyDBInstanceSpec ModifyDbProxyInstanceSsl ModifySecurityIps ResetAccountPassword",
  sts: "AssumeRole GetCallerIdentity",
  vpc: "AllocateEipAddress AssociateEipAddress AssociateRouteTable CreateNatGateway CreateRouteEntry CreateRouteTable CreateSnatEntry CreateVSwitch CreateVpc DeleteNatGateway DeleteRouteEntry DeleteRouteTable DeleteSnatEntry DeleteVSwitch DeleteVpc DescribeEipAddresses DescribeNatGateways DescribeRouteEntryList DescribeRouteTableList DescribeSnatTableEntries DescribeVSwitches DescribeVpcs ModifyEipAddressAttribute ModifyNatGatewayAttribute ModifyRouteEntry ModifyRouteTableAttributes ModifySnatEntry ModifyVSwitchAttribute ModifyVpcAttribute ReleaseEipAddress UnassociateEipAddress UnassociateRouteTable",
};
/**
 * Every parameter of the operations of these services. A `*` marks one that a request must
 * have, and `Tag` stands for `Tag.1.Key`, `Tag.1.Value` and so on.
 */
const PARAMETERS = {
  alidns: {
    AddDomain: "DomainName* GroupId ResourceGroupId",
    AddDomainRecord: "DomainName* Line Priority RR* TTL Type* Value*",
    DeleteDomain: "DomainName*",
    DeleteDomainRecord: "RecordId*",
    DescribeDomainInfo: "DomainName* NeedDetailAttributes",
    DescribeDomainRecordInfo: "RecordId*",
    DescribeDomainRecords:
      "Direction DomainName* GroupId KeyWord Line OrderBy PageNumber PageSize RRKeyWord SearchMode Status Type TypeKeyWord ValueKeyWord",
    DescribeDomains: "GroupId KeyWord PageNumber PageSize ResourceGroupId SearchMode Starmark",
    UpdateDomainRecord: "Line Priority RR* RecordId* TTL Type* Value*",
  },
  kvstore: {
    CreateInstance:
      "Appendonly AutoRenew AutoRenewPeriod AutoUseCoupon BackupId BusinessInfo Capacity ChargeType ClusterBackupId ConnectionStringPrefix CouponNo DedicatedHostGroupId DryRun EngineVersion GlobalInstance GlobalInstanceId GlobalSecurityGroupIds InstanceClass InstanceEndpointType InstanceName InstanceType MaintainEndTime MaintainStartTime NetworkType NodeType ParamGroupId Password Period Port PrivateIpAddress ReadOnlyCount RecoverConfigMode RegionId* ReplicaCount ResourceGroupId RestoreTime SecondaryZoneId ShardCount SlaveReadOnlyCount SlaveReplicaCount SrcDBInstanceId Tag Token VSwitchId VpcId ZoneId",
    DeleteInstance: "GlobalInstanceId InstanceId*",
    DescribeInstanceAttribute: "InstanceId*",
    DescribeInstanceSSL: "InstanceId*",
    DescribeInstances:
      "ArchitectureType ChargeType EditionType EngineVersion Expired GlobalInstance InstanceClass InstanceIds InstanceStatus InstanceType NetworkType NodeType PageNumber PageSize PrivateIp RegionId ResourceGroupId SearchKey Tag VSwitchId VpcId ZoneId",
    DescribeSecurityIps: "InstanceId*",
    ModifyInstanceAttribute: "InstanceId* InstanceName InstanceReleaseProtection NewPassword",
    ModifyInstanceSSL: "ConnectionStringPrefix InstanceId* Restful SSLEnabled*",
    ModifyInstanceSpec:
      "AutoPay BusinessInfo ClientToken CouponNo EffectiveTime ForceTrans ForceUpgrade InstanceClass InstanceId* MajorVersion NodeType OrderType ReadOnlyCount RegionId ReplicaCount SecondaryZoneId ShardCount SlaveReadOnlyCount SlaveReplicaCount SourceBiz Storage StorageType",
    ModifySecurityIps:
      "InstanceId* ModifyMode SecurityIpGroupAttribute SecurityIpGroupName SecurityIps*",
    ResetAccountPassword: "AccountName* AccountPassword* InstanceId* SourceBiz",
  },
  vpc: {
    AllocateEipAddress:
      "ActivityId AutoPay Bandwidth ClientToken Description ISP InstanceChargeType InstanceId InternetChargeType IpAddress Name Netmode Period PricingCycle PublicIpAddressPoolId RegionId* ResourceGroupId SecurityProtectionTypes Tag Zone",
    AssociateEipAddress:
      "AllocationId* ClientToken InstanceId* InstanceRegionId InstanceType Mode PrivateIpAddress RegionId VpcId",
    AssociateRouteTable: "ClientToken RegionId* RouteTableId* VSwitchId*",
    CreateNatGateway:
      "AccessMode AutoPay AvailabilityMode ClientToken Description Duration EipBindMode IcmpReplyEnabled InstanceChargeType InternetChargeType Ipv4Prefix Ipv6Config Name NatIp NatType NetworkType PricingCycle PrivateLinkEnabled RegionId* SecurityProtectionEnabled Spec Tag VSwitchId VpcId*",
    CreateRouteEntry:
      "ClientToken Description DestinationCidrBlock* DryRun NextHopId NextHopList NextHopType RegionId RouteEntryName RouteTableId*",
    CreateRouteTable: "AssociateType ClientToken Description RegionId* RouteTableName Tag VpcId*",
    CreateSnatEntry:
      "ClientToken DryRun EipAffinity MatchType NetworkInterfaceId RegionId* SnatEntryName SnatIp SnatTableId* SourceCIDR SourceVSwitchId",
    CreateVSwitch:
      "CidrBlock CidrMask ClientToken Description Ipv6CidrBlock Ipv6CidrMask Ipv6Only RegionId Tag VSwitchName VpcId* VpcIpv6CidrBlock ZoneId*",
    CreateVpc:
      "CidrBlock ClientToken Description DryRun EnableDnsHostname EnableIpv6 Ipv4CidrMask Ipv4IpamPoolId Ipv6CidrBlock Ipv6CidrMask Ipv6IpamPoolId Ipv6Isp RegionId* ResourceGroupId Tag UserCidr VpcName",
    DeleteNatGateway: "Force NatGatewayId* RegionId*",
    DeleteRouteEntry:
      "DestinationCidrBlock DryRun NextHopId NextHopList RegionId RouteEntryId RouteTableId",
    DeleteRouteTable: "RegionId* RouteTableId*",
    DeleteSnatEntry: "ClientToken RegionId* SnatEntryId* SnatTableId*",
    DeleteVSwitch: "DryRun RegionId VSwitchId*",
    DeleteVpc: "ClientToken DryRun ForceDelete RegionId VpcId*",
    DescribeEipAddresses:
      "AllocationId AssociatedInstanceId AssociatedInstanceType ChargeType DryRun EipAddress EipName ISP IncludeReservationData LockReason PageNumber PageSize PublicIpAddressPoolId RegionId* ResourceGroupId SecurityProtectionEnabled SegmentInstanceId ServiceManaged Status Tag",
    DescribeNatGateways:
      "AvailabilityMode DryRun InstanceChargeType Name NatGatewayId NatType NetworkType PageNumber PageSize RegionId* ResourceGroupId Spec Status Tag VpcId ZoneId",
    DescribeRouteEntryList:
      "DestCidrBlockList DestinationCidrBlock IpVersion MaxResult NextHopId NextHopType NextToken RegionId* RouteEntryId RouteEntryName RouteEntryType RouteTableId* ServiceType",
    DescribeRouteTableList:
      "PageNumber PageSize RegionId* ResourceGroupId RouteTableId RouteTableName RouteTableType RouterId RouterType Tag VpcId",
    DescribeSnatTableEntries:
      "NatGatewayId NetworkInterfaceIds PageNumber PageSize RegionId* SnatEntryId SnatEntryName SnatIp SnatTableId SourceCIDR SourceVSwitchId",
    DescribeVSwitches:
      "DryRun EnableIpv6 Ipv6Only IsDefault PageNumber PageSize RegionId ResourceGroupId RouteTableId Tag VSwitchId VSwitchName VSwitchOwnerId VpcId ZoneId",
    DescribeVpcs:
      "DhcpOptionsSetId DryRun EnableIpv6 IsDefault PageNumber PageSize RegionId* ResourceGroupId Tag VpcId VpcName VpcOwnerId",
    ModifyEipAddressAttribute: "AllocationId* Bandwidth Description Name RegionId",
    ModifyNatGatewayAttribute:
      "Description EipBindMode EnableSessionLog IcmpReplyEnabled Ipv6Config LogDelivery Name NatGatewayId* RegionId*",
    ModifyRouteEntry:
      "Description DestinationCidrBlock DryRun NewNextHopId NewNextHopType RegionId* RouteEntryId RouteEntryName RouteTableId",
    ModifyRouteTableAttributes:
      "Description RegionId* RoutePropagationEnable RouteTableId* RouteTableName",
    ModifySnatEntry:
      "ClientToken DryRun EipAffinity NetworkInterfaceId RegionId* SnatEntryId* SnatEntryName SnatIp SnatTableId*",
    ModifyVSwitchAttribute:
      "Description EnableDns64 EnableIPv6 Ipv6CidrBlock Ipv6CidrMask RegionId VSwitchId* VSwitchName VpcIpv6CidrBlock",
    ModifyVpcAttribute:
      "CidrBlock Description EnableDnsHostname EnableIPv6 Ipv6CidrBlock Ipv6Isp RegionId VpcId* VpcName",
    ReleaseEipAddress: "AllocationId* RegionId",
    UnassociateEipAddress:
      "AllocationId* ClientToken Force InstanceId InstanceType PrivateIpAddress RegionId",
    UnassociateRouteTable: "ClientToken RegionId* RouteTableId* VSwitchId*",
  },
};
/** ROA operations of Function Compute 3.0. `{}` stands for one path segment. */
const FC = {
  CreateAlias: "POST /functions/{}/aliases",
  CreateCustomDomain: "POST /custom-domains",
  CreateFunction: "POST /functions",
  CreateTrigger: "POST /functions/{}/triggers",
  DeleteAlias: "DELETE /functions/{}/aliases/{}",
  DeleteAsyncInvokeConfig: "DELETE /functions/{}/async-invoke-config",
  DeleteConcurrencyConfig: "DELETE /functions/{}/concurrency",
  DeleteCustomDomain: "DELETE /custom-domains/{}",
  DeleteFunction: "DELETE /functions/{}",
  DeleteTrigger: "DELETE /functions/{}/triggers/{}",
  GetAlias: "GET /functions/{}/aliases/{}",
  GetAsyncInvokeConfig: "GET /functions/{}/async-invoke-config",
  GetConcurrencyConfig: "GET /functions/{}/concurrency",
  GetCustomDomain: "GET /custom-domains/{}",
  GetFunction: "GET /functions/{}",
  GetTrigger: "GET /functions/{}/triggers/{}",
  InvokeFunction: "POST /functions/{}/invocations",
  PutAsyncInvokeConfig: "PUT /functions/{}/async-invoke-config",
  PutConcurrencyConfig: "PUT /functions/{}/concurrency",
  TagResources: "POST /tags-v2",
  UntagResources: "DELETE /tags-v2",
  UpdateAlias: "PUT /functions/{}/aliases/{}",
  UpdateCustomDomain: "PUT /custom-domains/{}",
  UpdateFunction: "PUT /functions/{}",
  UpdateTrigger: "PUT /functions/{}/triggers/{}",
};
/**
 * Operations of Message Service, which a request does not name. `{}` stands for one path
 * segment, a query has `?` in front of the parameters that may be missing, and `root` is
 * the root element of the body. `needs` has the permission that RAM checks and the
 * resource it checks it on.
 */
const MNS = {
  CreateQueue: { sends: "PUT /queues/{}", root: "Queue", needs: "CreateQueue /queues/{}" },
  SetQueueAttributes: {
    sends: "PUT /queues/{} metaoverride=true",
    root: "Queue",
    needs: "SetQueueAttributes /queues/{}",
  },
  GetQueueAttributes: { sends: "GET /queues/{}", needs: "GetQueueAttributes /queues/{}" },
  DeleteQueue: { sends: "DELETE /queues/{}", needs: "DeleteQueue /queues/{}" },
  CreateTopic: { sends: "PUT /topics/{}", root: "Topic", needs: "CreateTopic /topics/{}" },
  SetTopicAttributes: {
    sends: "PUT /topics/{} metaoverride=true",
    root: "Topic",
    needs: "SetTopicAttributes /topics/{}",
  },
  GetTopicAttributes: { sends: "GET /topics/{}", needs: "GetTopicAttributes /topics/{}" },
  DeleteTopic: { sends: "DELETE /topics/{}", needs: "DeleteTopic /topics/{}" },
  Subscribe: {
    sends: "PUT /topics/{}/subscriptions/{}",
    root: "Subscription",
    needs: "Subscribe /topics/{}/subscriptions/{}",
  },
  SetSubscriptionAttributes: {
    sends: "PUT /topics/{}/subscriptions/{} metaoverride=true",
    root: "Subscription",
    needs: "SetSubscriptionAttributes /topics/{}/subscriptions/{}",
  },
  GetSubscriptionAttributes: {
    sends: "GET /topics/{}/subscriptions/{}",
    needs: "GetSubscriptionAttributes /topics/{}/subscriptions/{}",
  },
  Unsubscribe: {
    sends: "DELETE /topics/{}/subscriptions/{}",
    needs: "Unsubscribe /topics/{}/subscriptions/{}",
  },
  SendMessage: {
    sends: "POST /queues/{}/messages",
    root: "Message",
    needs: "SendMessage /queues/{}/messages",
  },
  BatchSendMessage: {
    sends: "POST /queues/{}/messages",
    root: "Messages",
    needs: "SendMessage /queues/{}/messages",
  },
  ReceiveMessage: {
    sends: "GET /queues/{}/messages ?waitseconds=\\d+",
    needs: "ReceiveMessage /queues/{}/messages",
  },
  BatchReceiveMessage: {
    sends: "GET /queues/{}/messages numOfMessages=\\d+ ?waitseconds=\\d+",
    needs: "ReceiveMessage /queues/{}/messages",
  },
  DeleteMessage: {
    sends: "DELETE /queues/{}/messages ReceiptHandle=[\\w+/=-]+",
    needs: "DeleteMessage /queues/{}/messages",
  },
  PublishMessage: {
    sends: "POST /topics/{}/messages",
    root: "Message",
    needs: "PublishMessage /topics/{}/messages",
  },
};
/** Operations of Log Service, in the same form. The path of a resource starts at the project. */
const SLS = {
  // It goes to the region, since there is no project yet.
  CreateProject: { sends: "POST /", needs: "CreateProject project/{projectName}", region: true },
  GetProject: { sends: "GET /", needs: "GetProject project" },
  UpdateProject: { sends: "PUT /", needs: "UpdateProject project" },
  DeleteProject: { sends: "DELETE / ?forceDelete=true", needs: "DeleteProject project" },
  CreateLogStore: {
    sends: "POST /logstores",
    needs: "CreateLogStore project/logstore/{logstoreName}",
  },
  GetLogStore: { sends: "GET /logstores/{}", needs: "GetLogStore project/logstore/{}" },
  UpdateLogStore: { sends: "PUT /logstores/{}", needs: "UpdateLogStore project/logstore/{}" },
  DeleteLogStore: { sends: "DELETE /logstores/{}", needs: "DeleteLogStore project/logstore/{}" },
  CreateIndex: { sends: "POST /logstores/{}/index", needs: "CreateIndex project/logstore/{}" },
  GetIndex: { sends: "GET /logstores/{}/index", needs: "GetIndex project/logstore/{}" },
  UpdateIndex: { sends: "PUT /logstores/{}/index", needs: "UpdateIndex project/logstore/{}" },
  DeleteIndex: { sends: "DELETE /logstores/{}/index", needs: "DeleteIndex project/logstore/{}" },
  PutLogs: { sends: "POST /logstores/{}/shards/lb", needs: "PostLogStoreLogs project/logstore/{}" },
  GetLogsV2: { sends: "POST /logstores/{}/logs", needs: "GetLogStoreLogs project/logstore/{}" },
};
/** @param {Uint8Array | string} body */
const textOf = (body) => (typeof body === "string" ? body : new TextDecoder().decode(body));
/** @param {string} path */
const patternOf = (path) => new RegExp(`^${path.replaceAll("{}", "([^/]+)")}$`);
/** @param {Record<string, { sends: string }>} table */
const routesOf = (table, service) =>
  Object.entries(table).map(([action, { sends }]) => {
    const [method, path] = sends.split(" ");
    return [`${service} ${action}`, { service, method, path: patternOf(path) }];
  });
/**
 * Every documented operation, as `<service> <name>`.
 * @type {Map<string, { service: keyof typeof SERVICES, method: string, path: RegExp }>}
 */
export const OPERATIONS = new Map([
  ...routesOf(MNS, "mns"),
  ...routesOf(SLS, "sls"),
  ...Object.entries(RPC).flatMap(([service, actions]) =>
    actions
      .split(" ")
      .map((action) => [`${service} ${action}`, { service, method: "POST", path: /^\/$/ }]),
  ),
  ...Object.entries(FC).map(([action, route]) => {
    const [method, path] = route.split(" ");
    const pattern = patternOf(`/${SERVICES.fc.version}${path}`);
    return [`fc ${action}`, { service: "fc", method, path: pattern }];
  }),
]);

/** @param {string} template @param {string} region @param {string} account */
const fill = (template, region, account) =>
  template.replace("{region}", region).replace("{account}", account);
/** The documented hosts of a service in one region. @param {string} service @param {string} region @param {string} account */
export const hostsOf = (service, region, account) =>
  service === "oss"
    ? [fill(OSS_HOST, region, account)]
    : service === "kvstore" && /^cn-hangzhou(?:-finance)?$/.test(region)
      ? ["r-kvstore.aliyuncs.com"]
      : SERVICES[service]?.hosts.map((host) => fill(host, region, account));

/**
 * A permission that RAM checks, and the last field of the resource it checks it on.
 * @typedef {{ action: string, resource: string }} Need
 */
/**
 * Find the operation of a request that does not name it. It throws on a request that is
 * in no row, so nothing undocumented can pass.
 * @param {Record<string, { sends: string, root?: string, needs: string, region?: true }>} table
 * @param {{ method: string, path: string, search: string, body: Uint8Array | string }} request
 */
function lookUp(table, { method, path, search, body }) {
  // The root of an XML document, behind its declaration.
  const root = /^\s*(?:<\?[^>]*>\s*)?<(\w+)[\s>]/.exec(textOf(body))?.[1];
  const query = search.split("&").filter(Boolean);
  for (const [operation, row] of Object.entries(table)) {
    const [verb, route, ...parameters] = row.sends.split(" ");
    const match = patternOf(route).exec(path);
    if (verb !== method || !match || row.root !== root) continue;
    const left = new Set(query);
    const fits = parameters.every((parameter) => {
      const pattern = new RegExp(`^${parameter.replace("?", "")}$`);
      const found = query.find((pair) => pattern.test(pair));
      if (found) left.delete(found);
      return found || parameter.startsWith("?");
    });
    if (fits && !left.size) return { operation, row, names: match.slice(1) };
  }
  throw new Error(`Unknown request: ${method} ${path}?${search}${root ? ` with a ${root}` : ""}`);
}
/** @param {string} needs @param {string[]} names */
const fillIn = (needs, names) => {
  let at = 0;
  const [action, resource] = needs.split(" ");
  return [action, resource.replaceAll("{}", () => names[at++])];
};
/**
 * The operation of a Message Service request, and the permission it needs.
 * @param {{ method: string, path: string, search: string, body: Uint8Array | string }} request
 * @returns {{ operation: string, names: string[], needs: Need[] }}
 */
export function mnsOperation(request) {
  const { operation, row, names } = lookUp(MNS, request);
  const [action, resource] = fillIn(row.needs, names);
  return { operation, names, needs: [{ action: "mns:" + action, resource }] };
}
/**
 * The same for Log Service. `project` is in the host of the request, unless the
 * request creates one.
 * @param {{ method: string, path: string, search: string, body: Uint8Array | string, project?: string }} request
 * @returns {{ operation: string, names: string[], needs: Need[] }}
 */
export function slsOperation({ project, ...request }) {
  // Requests to a region and to a project have rows of their own.
  const table = Object.fromEntries(
    Object.entries(SLS).filter(([, row]) => (row.region === true) === (project === undefined)),
  );
  // Log Service takes no XML, and its bodies may be compressed.
  const { operation, row, names } = lookUp(table, { ...request, body: "" });
  // What a request creates is only named in its body.
  const made = /\{(\w+)\}/.exec(row.needs)?.[1];
  const [action, resource] = fillIn(
    made ? row.needs.replace(`{${made}}`, JSON.parse(textOf(request.body))[made]) : row.needs,
    names,
  );
  const path = project === undefined ? resource : resource.replace("project", "project/" + project);
  return { operation, names, needs: [{ action: "log:" + action, resource: path }] };
}
/** The project in the host of a Log Service request. @param {string} host @param {string} region */
export const projectOf = (host, region) => {
  const [endpoint] = hostsOf("sls", region, "");
  return host === endpoint || !host.endsWith("." + endpoint)
    ? undefined
    : host.slice(0, -endpoint.length - 1);
};

const KEY = "key/{KeyId}",
  ALIAS = "{AliasName}",
  SECRET = "secret/{SecretName}",
  NAMESPACE = "repository/{InstanceId}/{NamespaceName}",
  REPOSITORY = "repository/{InstanceId}/{RepoNamespaceName}/{RepoName}",
  DOMAIN = "domain/{DomainName}",
  TAIR = "instance/{InstanceId}",
  EIP = "eip/{AllocationId}",
  NAT_GATEWAY = "natgateway/{NatGatewayId}",
  SNAT_TABLE = "snattable/{SnatTableId}",
  ROUTE_TABLE = "routetable/{RouteTableId}",
  VSWITCH = "vswitch/{VSwitchId}";
/**
 * The resources on which RAM checks an RPC operation. `{…}` is a parameter of the request.
 * RAM checks an operation that is not here on every resource.
 */
const CHECKED_ON = {
  alidns: {
    AddDomainRecord: DOMAIN,
    DeleteDomain: DOMAIN,
    DeleteDomainRecord: DOMAIN,
    DescribeDomainRecordInfo: DOMAIN,
    DescribeDomainRecords: DOMAIN,
    UpdateDomainRecord: DOMAIN,
  },
  cr: {
    CreateNamespace: "repository/{InstanceId}",
    DeleteNamespace: NAMESPACE,
    GetNamespace: NAMESPACE,
    UpdateNamespace: NAMESPACE,
    CreateRepository: "repository/{InstanceId}/{RepoNamespaceName}",
    DeleteRepository: REPOSITORY,
    GetRepository: REPOSITORY,
    UpdateRepository: REPOSITORY,
    GetAuthorizationToken: "instance/{InstanceId}",
  },
  kms: {
    CancelKeyDeletion: KEY,
    // The key is the one that encrypted the data.
    Decrypt: KEY,
    DescribeKey: KEY,
    DisableKey: KEY,
    EnableKey: KEY,
    Encrypt: KEY,
    GenerateDataKey: KEY,
    ScheduleKeyDeletion: KEY,
    UpdateKeyDescription: KEY,
    ListKeys: "key/*",
    DeleteAlias: `${ALIAS} ${KEY}`,
    UpdateAlias: `${ALIAS} ${KEY}`,
    ListAliases: "alias/*",
    DeleteSecret: SECRET,
    DescribeSecret: SECRET,
    GetSecretValue: SECRET,
    PutSecretValue: SECRET,
    RestoreSecret: SECRET,
    UpdateSecret: SECRET,
    ListSecrets: "secret/*",
  },
  kvstore: {
    CreateInstance: "instance/*",
    DeleteInstance: TAIR,
    DescribeInstanceAttribute: TAIR,
    DescribeInstanceSSL: TAIR,
    DescribeInstances: "instance/*",
    DescribeSecurityIps: TAIR,
    ModifyInstanceAttribute: TAIR,
    ModifyInstanceSSL: TAIR,
    ModifyInstanceSpec: TAIR,
    ModifySecurityIps: TAIR,
    ResetAccountPassword: TAIR,
  },
  vpc: {
    AllocateEipAddress: "eip/*",
    // Also on the gateway that gets the address.
    AssociateEipAddress: `${EIP} natgateway/{InstanceId}`,
    DescribeEipAddresses: "eip/*",
    ModifyEipAddressAttribute: EIP,
    ReleaseEipAddress: EIP,
    UnassociateEipAddress: EIP,
    CreateNatGateway: "natgateway/*",
    DeleteNatGateway: NAT_GATEWAY,
    DescribeNatGateways: "natgateway/*",
    ModifyNatGatewayAttribute: NAT_GATEWAY,
    CreateSnatEntry: "snattable/*",
    DeleteSnatEntry: SNAT_TABLE,
    DescribeSnatTableEntries: SNAT_TABLE,
    ModifySnatEntry: SNAT_TABLE,
    AssociateRouteTable: VSWITCH,
    CreateRouteTable: "routetable/*",
    DeleteRouteTable: ROUTE_TABLE,
    DescribeRouteTableList: "routetable/*",
    ModifyRouteTableAttributes: ROUTE_TABLE,
    UnassociateRouteTable: VSWITCH,
    CreateRouteEntry: ROUTE_TABLE,
    DeleteRouteEntry: ROUTE_TABLE,
    DescribeRouteEntryList: ROUTE_TABLE,
    ModifyRouteEntry: ROUTE_TABLE,
    CreateVSwitch: "vpc/{VpcId} vswitch/*",
    DeleteVSwitch: VSWITCH,
    DescribeVSwitches: "vswitch/*",
    ModifyVSwitchAttribute: VSWITCH,
    CreateVpc: "vpc/*",
    DeleteVpc: "vpc/{VpcId}",
    DescribeVpcs: "vpc/{VpcId}",
    ModifyVpcAttribute: "vpc/{VpcId}",
  },
};
const GROUP = "group/{GroupName}",
  USER = "user/{UserName}",
  ROLE = "role/{RoleName}",
  POLICY = "policy/{PolicyName}",
  /** Policies that Alibaba Cloud maintains are in an account of its own. */
  ANY_POLICY = `${POLICY} acs:ram:*:system:policy/{PolicyName}`,
  SECURITY_GROUP = "securitygroup/{SecurityGroupId}",
  DATABASE = "dbinstance/{DBInstanceId}";
/**
 * The same for the other services. No binding asks for these permissions, so no request is
 * compared with them. docs/services.md lists them for whoever writes the policy of a deployer.
 * A resource of another service is written out.
 */
const LISTED_ON = {
  ecs: {
    CreateSecurityGroup: "securitygroup/* acs:vpc:{region}:{account}:vpc/{VpcId}",
    DeleteSecurityGroup: SECURITY_GROUP,
    DescribeSecurityGroupAttribute: SECURITY_GROUP,
    DescribeSecurityGroups: "securitygroup/*",
    ModifySecurityGroupAttribute: SECURITY_GROUP,
    RevokeSecurityGroup: SECURITY_GROUP,
  },
  fc: { DeleteCustomDomain: "custom-domains/{domainName}" },
  ram: {
    AddUserToGroup: `${GROUP} ${USER}`,
    AttachPolicyToGroup: `${GROUP} ${ANY_POLICY}`,
    AttachPolicyToRole: `${ROLE} ${ANY_POLICY}`,
    AttachPolicyToUser: `${USER} ${ANY_POLICY}`,
    CreateAccessKey: USER,
    CreateGroup: "group/*",
    CreatePolicy: POLICY,
    CreatePolicyVersion: POLICY,
    CreateRole: ROLE,
    CreateUser: "user/*",
    DeleteAccessKey: USER,
    DeleteGroup: GROUP,
    DeletePolicy: POLICY,
    DeletePolicyVersion: POLICY,
    DeleteRole: ROLE,
    DeleteUser: USER,
    DetachPolicyFromGroup: `${GROUP} ${ANY_POLICY}`,
    DetachPolicyFromRole: `${ROLE} ${ANY_POLICY}`,
    DetachPolicyFromUser: `${USER} ${ANY_POLICY}`,
    GetGroup: GROUP,
    GetPolicy: ANY_POLICY,
    GetRole: ROLE,
    GetUser: USER,
    ListAccessKeys: USER,
    ListEntitiesForPolicy: ANY_POLICY,
    ListGroupsForUser: USER,
    ListPolicies: "policy/*",
    ListPoliciesForGroup: GROUP,
    ListPoliciesForRole: ROLE,
    ListPoliciesForUser: USER,
    ListPolicyVersions: ANY_POLICY,
    RemoveUserFromGroup: `${GROUP} ${USER}`,
    UpdateAccessKey: USER,
    UpdateGroup: GROUP,
    UpdatePolicyDescription: POLICY,
    UpdateRole: ROLE,
    UpdateUser: USER,
  },
  rds: {
    CreateAccount: DATABASE,
    CreateDatabase: DATABASE,
    DeleteDBInstance: DATABASE,
    DescribeAccounts: DATABASE,
    DescribeDBInstanceAttribute: DATABASE,
    DescribeDBInstanceSSL: DATABASE,
    DescribeDBProxy: DATABASE,
    DescribeDatabases: DATABASE,
    GetDbProxyInstanceSsl: "dbinstance/{DbInstanceId}",
    GrantAccountPrivilege: DATABASE,
    ModifyDBInstanceDeletionProtection: DATABASE,
    ModifyDBInstanceSSL: DATABASE,
    ModifyDBInstanceSpec: DATABASE,
    ModifyDbProxyInstanceSsl: "dbinstance/{DbInstanceId}",
    ModifySecurityIps: DATABASE,
    ResetAccountPassword: DATABASE,
  },
  sts: { AssumeRole: "acs:ram::{account}:role/{RoleName}" },
};
/** Actions whose name is not the one of their operation. */
const RENAMED = {
  DeleteAsyncInvokeConfig: "DeleteFunctionAsyncInvokeConfig",
  GetAsyncInvokeConfig: "GetFunctionAsyncInvokeConfig",
  PutAsyncInvokeConfig: "PutFunctionAsyncInvokeConfig",
};
/** What a `{}` stands for, by what is in front of it. */
const NAME_IN = {
  logstore: "logstoreName",
  queues: "QueueName",
  subscriptions: "SubscriptionName",
  topics: "TopicName",
};
/** The fields for region and account in the resource names of services that differ. */
const PLACE_OF = { alidns: ":{account}", ram: "*:{account}" };
/**
 * The permission of an operation as a policy names it, with every resource RAM checks it on.
 * `{…}` stands for a value of yours. Requests to OSS have `ossOperation`.
 * @param {string} service @param {string} operation
 * @returns {{ action: string, resources: string[] }}
 */
export function documentedPermission(service, operation) {
  const table = { mns: MNS, sls: SLS }[service];
  if (table) {
    const [action, on] = table[operation].needs.split(" ");
    const name = service === "sls" ? "log" : service;
    const resource = on
      .replace(/^project(?=$|\/logstore)/, "project/{projectName}")
      .replaceAll(/(\w+)\/\{\}/g, (_, kind) => `${kind}/{${NAME_IN[kind]}}`);
    return {
      action: `${name}:${action}`,
      resources: [`acs:${name}:{region}:{account}:${resource}`],
    };
  }
  const listed = (CHECKED_ON[service] ?? LISTED_ON[service])?.[operation];
  const prefix = `acs:${service}:${PLACE_OF[service] ?? "{region}:{account}"}:`;
  return {
    action: `${RAM_NAMES[service] ?? service}:${RENAMED[operation] ?? operation}`,
    resources: (listed?.split(" ") ?? []).map((on) =>
      on.startsWith("acs:") ? on : prefix + on.replace(/^\{AliasName\}$/, "alias/{AliasName}"),
    ),
  };
}
/**
 * What KMS also checks on the key that encrypts a secret, if the secret was created with
 * one. It is in the description of each operation, and not in its list of permissions.
 */
const CHECKED_ON_SECRET_KEY = {
  CreateSecret: "kms:GenerateDataKey",
  GetSecretValue: "kms:Decrypt",
  PutSecretValue: "kms:GenerateDataKey",
};
/** What RAM calls the services whose permissions have another name. */
const RAM_NAMES = { cas: "yundun-cert" };
/**
 * The permissions an RPC operation needs.
 * @param {string} service
 * @param {string} action
 * @param {Record<string, string>} form The parameters of the request, and those of what it names by an ID.
 * @returns {Need[]}
 */
export function rpcNeeds(service, action, form) {
  const onKey = form.EncryptionKeyId && secretKeyPermissionOf(service, action);
  return [
    ...(CHECKED_ON[service]?.[action] ?? "*").split(" ").map((resource) => ({
      action: `${RAM_NAMES[service] ?? service}:${action}`,
      resource: resource.replaceAll(/\{(\w+)\}/g, (_, name) => form[name] ?? "?"),
    })),
    ...(onKey ? [{ action: onKey, resource: "key/" + form.EncryptionKeyId }] : []),
  ];
}
/**
 * The permission an operation on a secret needs on the key of that secret.
 * @param {string} service @param {string} operation @returns {string | undefined}
 */
export function secretKeyPermissionOf(service, operation) {
  if (service === "kms") return CHECKED_ON_SECRET_KEY[operation];
}

/**
 * The service, operation and API version a request is for. It throws when that is nothing
 * this file has. Requests to OSS have `ossOperation`.
 * @param {{ method: string, host: string, path: string, search: string, headers: Record<string, unknown>, body: Uint8Array | string }} request
 * @param {string} region
 * @returns {{ service: string, operation: string, version: unknown }}
 */
export function operationOf(request, region) {
  const { headers, host } = request;
  if (headers["x-mns-version"])
    return {
      service: "mns",
      operation: mnsOperation(request).operation,
      version: headers["x-mns-version"],
    };
  if (headers["x-log-apiversion"]) {
    const { operation } = slsOperation({ ...request, project: projectOf(host, region) });
    return { service: "sls", operation, version: headers["x-log-apiversion"] };
  }
  const operation = String(headers["x-acs-action"]);
  const version = headers["x-acs-version"];
  // Services share some names of operations, and no version.
  const services = Object.keys(SERVICES).filter((s) => OPERATIONS.has(`${s} ${operation}`));
  if (!services.length)
    throw new Error(`${operation} is not a documented operation in scripts/lib/official.mjs`);
  const service = services.find((s) => SERVICES[s].version === version) ?? services[0];
  return { service, operation, version };
}
/**
 * What is wrong with a request, compared with the documentation of its operation.
 * Signatures are checked in wire.mjs.
 * @param {Parameters<typeof operationOf>[0]} request
 * @param {{ region: string, account: string }} place
 * @returns {string[]}
 */
export function protocolProblems(request, { region, account }) {
  let known;
  try {
    known = operationOf(request, region);
  } catch (cause) {
    return [cause.message];
  }
  const { service, operation: action, version } = known;
  const { method, host, path } = request;
  const { method: verb, path: pattern } = OPERATIONS.get(`${service} ${action}`);
  const problems = [];
  const hosts = hostsOf(service, region, account);
  // A project is one label in front of the host.
  const project = service === "sls" ? projectOf(host, region) : undefined;
  if (!hosts.includes(project === undefined ? host : host.slice(project.length + 1)))
    problems.push(`${action} goes to ${host}, documented as ${hosts.join(" or ")}`);
  if (version !== SERVICES[service].version)
    problems.push(
      `${action} uses API version ${version}, documented as ${service} ${SERVICES[service].version}`,
    );
  if (method !== verb || !pattern.test(path))
    problems.push(
      `${action} is sent as ${method} ${path}, documented as ${verb} ${pattern.source}`,
    );
  return problems;
}

/**
 * What is wrong with the parameters of an RPC request, for the services in PARAMETERS.
 * @param {Parameters<typeof operationOf>[0]} request @param {string} region @returns {string[]}
 */
export function parameterProblems(request, region) {
  const { service, operation } = operationOf(request, region);
  const row = PARAMETERS[service]?.[operation];
  if (!row) return [];
  const sent = [...new URLSearchParams(textOf(request.body))];
  const names = new Set(row.split(" ").map((name) => name.replace("*", "")));
  const given = new Set(sent.filter(([, value]) => value !== "").map(([name]) => name));
  return [
    ...sent
      .filter(([name]) => !names.has(name.replace(/^Tag\.\d+\.(?:Key|Value)$/, "Tag")))
      .map(([name]) => `${operation} sends ${name}, which is not documented`),
    ...row
      .split(" ")
      .filter((name) => name.endsWith("*") && !given.has(name.slice(0, -1)))
      .map((name) => `${operation} does not send ${name.slice(0, -1)}`),
  ];
}

/**
 * The last field of the resource on which RAM checks an action, for bindings to the services
 * below. A binding that asks for anything else asks for too much, or for something that does
 * not help it.
 * @param {string} action
 * @param {{ target: string, project: string }} names
 * @returns {string | undefined}
 */
export function grantedOn(action, { target, project }) {
  const [service, operation] = action.split(":");
  const rowOf = (table) =>
    Object.values(table).find(({ needs }) => needs.startsWith(operation + " "))?.needs;
  switch (service) {
    case "kms":
    case "cr":
    case "alidns":
      return CHECKED_ON[service][operation]?.replaceAll(/\{\w+\}/g, target);
    case "mns":
      return rowOf(MNS)?.split(" ")[1].replaceAll("{}", target);
    case "log":
      return rowOf(SLS)
        ?.split(" ")[1]
        .replace("project", "project/" + project)
        .replaceAll("{}", target);
  }
}

/**
 * The action RAM checks for an operation of the same services. A binding asks for no other.
 * @param {string} service @param {string} operation @returns {string | undefined}
 */
export function permissionOf(service, operation) {
  if (["alidns", "cr", "kms"].includes(service)) return `${service}:${operation}`;
  if (service === "mns") return "mns:" + MNS[operation]?.needs.split(" ")[0];
  if (service === "sls") return "log:" + SLS[operation]?.needs.split(" ")[0];
}

/** Subresources of a bucket, and what each method on them does. An empty name is the bucket. */
const BUCKET = {
  "": { DELETE: "DeleteBucket", PUT: "PutBucket" },
  acl: { GET: "GetBucketAcl", PUT: "PutBucketAcl" },
  bucketInfo: { GET: "GetBucketInfo" },
  cors: { DELETE: "DeleteBucketCors", GET: "GetBucketCors", PUT: "PutBucketCors" },
  encryption: {
    DELETE: "DeleteBucketEncryption",
    GET: "GetBucketEncryption",
    PUT: "PutBucketEncryption",
  },
  lifecycle: {
    DELETE: "DeleteBucketLifecycle",
    GET: "GetBucketLifecycle",
    PUT: "PutBucketLifecycle",
  },
  policy: { DELETE: "DeleteBucketPolicy", GET: "GetBucketPolicy", PUT: "PutBucketPolicy" },
  publicAccessBlock: {
    DELETE: "DeleteBucketPublicAccessBlock",
    GET: "GetBucketPublicAccessBlock",
    PUT: "PutBucketPublicAccessBlock",
  },
  tagging: { DELETE: "DeleteBucketTagging", GET: "GetBucketTagging", PUT: "PutBucketTagging" },
  versioning: { GET: "GetBucketVersioning", PUT: "PutBucketVersioning" },
  versions: { GET: "ListObjectVersions" },
};
/** The same for objects. HEAD is `HeadObject`, and needs the permission of GET. */
const OBJECT = {
  "": { DELETE: "DeleteObject", GET: "GetObject", HEAD: "GetObject", PUT: "PutObject" },
  acl: { GET: "GetObjectAcl", PUT: "PutObjectAcl" },
  tagging: { DELETE: "DeleteObjectTagging", GET: "GetObjectTagging", PUT: "PutObjectTagging" },
};
/** The permission OSS checks when a request names a version. For objects themselves it comes on top. */
const OF_VERSION = {
  DeleteObject: "DeleteObjectVersion",
  DeleteObjectTagging: "DeleteObjectVersionTagging",
  GetObject: "GetObjectVersion",
  GetObjectAcl: "GetObjectVersionAcl",
  GetObjectTagging: "GetObjectVersionTagging",
  PutObjectAcl: "PutObjectVersionAcl",
  PutObjectTagging: "PutObjectVersionTagging",
};
/** Query parameters that refine a request without changing what it does. */
const REFINEMENT =
  /^(x-oss-.+|response-.+|versionId|prefix|delimiter|max-keys|start-after|continuation-token|encoding-type|fetch-owner)$/;

/** @param {string} source */
function copySource(source) {
  const match = /^\/([^/]+)\/([^?]+)(?:\?versionId=([^&]+))?$/.exec(source);
  if (!match) throw new Error("Unreadable x-oss-copy-source: " + source);
  return {
    bucket: match[1],
    key: decodeURIComponent(match[2]),
    versionId: match[3] && decodeURIComponent(match[3]),
  };
}
/**
 * The operation of an OSS request, and every permission it needs. It throws on a
 * request it does not know, so a new operation cannot pass unchecked.
 * @param {{
 *   method: string,
 *   bucket: string,
 *   key: string,
 *   query: URLSearchParams,
 *   headers: Record<string, unknown>,
 *   deleted?: { Key: string, VersionId?: string }[],
 * }} request `deleted` lists what the body of a multi-object delete names.
 * @returns {{
 *   operation: string,
 *   versionId?: string,
 *   copyFrom?: { bucket: string, key: string, versionId?: string },
 *   needs: { action: string, bucket: string, key?: string }[],
 * }}
 */
export function ossOperation({ method, bucket, key, query, headers, deleted = [] }) {
  const unknown = () => {
    throw new Error(`Unknown OSS request: ${method} /${bucket}/${key}?${query}`);
  };
  const subresources = [...query.keys()].filter((name) => !REFINEMENT.test(name));
  if (subresources.length > 1) unknown();
  const [subresource = ""] = subresources;
  const versionId = query.get("versionId") || undefined;
  const need = (action, on = key, of = bucket) => ({
    action: "oss:" + action,
    bucket: of,
    ...(on ? { key: on } : {}),
  });

  if (!key) {
    if (versionId) unknown();
    if (subresource === "list-type" && method === "GET" && query.get("list-type") === "2")
      return { operation: "ListObjectsV2", needs: [need("ListObjects")] };
    if (subresource === "delete" && method === "POST")
      return {
        operation: "DeleteMultipleObjects",
        needs: deleted.flatMap(({ Key, VersionId }) => [
          need("DeleteObject", Key),
          ...(VersionId ? [need("DeleteObjectVersion", Key)] : []),
        ]),
      };
    const action = BUCKET[subresource]?.[method] ?? unknown();
    // A new bucket that states its ACL sets the ACL too.
    const acl = action === "PutBucket" && headers["x-oss-acl"] ? [need("PutBucketAcl")] : [];
    return { operation: action, needs: [need(action), ...acl] };
  }

  const action = OBJECT[subresource]?.[method] ?? unknown();
  const ofVersion = versionId ? (OF_VERSION[action] ?? unknown()) : undefined;
  const needs = ofVersion
    ? subresource
      ? [need(ofVersion)]
      : [need(action), need(ofVersion)]
    : [need(action)];
  const from = headers["x-oss-copy-source"];
  if (from === undefined) {
    if (headers["x-oss-tagging"]) needs.push(need("PutObjectTagging"));
    if (headers["x-oss-object-acl"]) needs.push(need("PutObjectAcl"));
    return { operation: method === "HEAD" ? "HeadObject" : action, versionId, needs };
  }
  if (action !== "PutObject") unknown();
  const copyFrom = copySource(String(from));
  needs.push(need("GetObject", copyFrom.key, copyFrom.bucket));
  if (copyFrom.versionId) needs.push(need("GetObjectVersion", copyFrom.key, copyFrom.bucket));
  if (headers["x-oss-tagging"]) {
    const read = copyFrom.versionId ? "GetObjectVersionTagging" : "GetObjectTagging";
    needs.push(need("PutObjectTagging"), need(read, copyFrom.key, copyFrom.bucket));
  }
  return { operation: "CopyObject", versionId, copyFrom, needs };
}
