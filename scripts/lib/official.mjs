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

/** `{region}` and `{account}` stand for one label. */
export const SERVICES = {
  alidns: { version: "2015-01-09", hosts: ["alidns.aliyuncs.com"] },
  ecs: { version: "2014-05-26", hosts: ["ecs.{region}.aliyuncs.com"] },
  fc: { version: "2023-03-30", hosts: ["{account}.{region}.fc.aliyuncs.com"] },
  ram: { version: "2015-05-01", hosts: ["ram.aliyuncs.com"] },
  rds: { version: "2014-08-15", hosts: ["rds.aliyuncs.com", "rds.{region}.aliyuncs.com"] },
  sts: { version: "2015-04-01", hosts: ["sts.{region}.aliyuncs.com"] },
  vpc: { version: "2016-04-28", hosts: ["vpc.{region}.aliyuncs.com"] },
};
/** OSS signs with OSS4-HMAC-SHA256 and has no API version. */
export const OSS_HOST = "oss-{region}.aliyuncs.com";

/** RPC operations. Each accepts `POST /`, and names itself in `x-acs-action`. */
const RPC = {
  alidns:
    "AddDomainRecord DeleteDomainRecord DescribeDomainRecordInfo DescribeDomainRecords DescribeDomains UpdateDomainRecord",
  ecs: "AuthorizeSecurityGroup CreateSecurityGroup DeleteSecurityGroup DescribeSecurityGroupAttribute DescribeSecurityGroups ModifySecurityGroupAttribute RevokeSecurityGroup",
  ram: "AddUserToGroup AttachPolicyToGroup AttachPolicyToRole AttachPolicyToUser CreateAccessKey CreateGroup CreatePolicy CreatePolicyVersion CreateRole CreateUser DeleteAccessKey DeleteGroup DeletePolicy DeletePolicyVersion DeleteRole DeleteUser DetachPolicyFromGroup DetachPolicyFromRole DetachPolicyFromUser GetGroup GetPolicy GetRole GetUser ListAccessKeys ListEntitiesForPolicy ListGroupsForUser ListPolicies ListPoliciesForGroup ListPoliciesForRole ListPoliciesForUser ListPolicyVersions RemoveUserFromGroup UpdateAccessKey UpdateGroup UpdatePolicyDescription UpdateRole UpdateUser",
  rds: "CreateAccount CreateDBInstance CreateDatabase DeleteDBInstance DescribeAccounts DescribeDBInstanceAttribute DescribeDBInstanceSSL DescribeDatabases GrantAccountPrivilege ModifyDBInstanceDeletionProtection ModifyDBInstanceSSL ModifyDBInstanceSpec ModifySecurityIps ResetAccountPassword",
  sts: "AssumeRole GetCallerIdentity",
  vpc: "CreateVSwitch CreateVpc DeleteVSwitch DeleteVpc DescribeVSwitches DescribeVpcs ModifyVSwitchAttribute ModifyVpcAttribute",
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
 * Every documented operation by name. The names of the APIs in use are unique.
 * @type {Map<string, { service: keyof typeof SERVICES, method: string, path: RegExp }>}
 */
export const OPERATIONS = new Map([
  ...Object.entries(RPC).flatMap(([service, actions]) =>
    actions.split(" ").map((action) => [action, { service, method: "POST", path: /^\/$/ }]),
  ),
  ...Object.entries(FC).map(([action, route]) => {
    const [method, path] = route.split(" ");
    const pattern = path.replaceAll("{}", "[^/]+");
    return [
      action,
      { service: "fc", method, path: new RegExp(`^/${SERVICES.fc.version}${pattern}$`) },
    ];
  }),
]);

/** @param {string} template @param {string} region @param {string} account */
const fill = (template, region, account) =>
  template.replace("{region}", region).replace("{account}", account);
/** The documented hosts of a service in one region. @param {string} service @param {string} region @param {string} account */
export const hostsOf = (service, region, account) =>
  service === "oss"
    ? [fill(OSS_HOST, region, account)]
    : SERVICES[service]?.hosts.map((host) => fill(host, region, account));

/**
 * What is wrong with an RPC or ROA request, compared with the documentation of
 * the operation it names. Signatures are checked in wire.mjs.
 * @param {{ method: string, host: string, path: string, headers: Record<string, unknown> }} request
 * @param {{ region: string, account: string }} place
 * @returns {string[]}
 */
export function protocolProblems({ method, host, path, headers }, { region, account }) {
  const action = String(headers["x-acs-action"]);
  const operation = OPERATIONS.get(action);
  if (!operation) return [`${action} is not a documented operation in scripts/lib/official.mjs`];
  const { service } = operation;
  const problems = [];
  const hosts = hostsOf(service, region, account);
  if (!hosts.includes(host))
    problems.push(`${action} goes to ${host}, documented as ${hosts.join(" or ")}`);
  const version = headers["x-acs-version"];
  if (version !== SERVICES[service].version)
    problems.push(
      `${action} uses API version ${version}, documented as ${service} ${SERVICES[service].version}`,
    );
  if (method !== operation.method || !operation.path.test(path))
    problems.push(
      `${action} is sent as ${method} ${path}, documented as ${operation.method} ${operation.path.source}`,
    );
  return problems;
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
