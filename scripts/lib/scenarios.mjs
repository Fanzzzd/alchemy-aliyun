// What the protocol audit makes the built package do, and the requests that
// Alibaba Cloud documents for it. capture.mjs runs each scenario in two regions
// and audit-protocol.mjs compares what was sent with what is written here.
//
// Write the expected requests from the documentation of the operation that a
// resource or binding is named after (official.mjs says where that is) and never
// from what the package sends, or the audit checks nothing.
//
// A request is written as `<Operation> <METHOD> <path>[?<query>]`, the way it is
// on the wire and with its parameters in alphabetical order. `{region}` stands for
// the region of the caller. Requests to Message Service and Log Service have the host in
// front of the path, since the account, the project and the network are part of it.
import { createHash } from "node:crypto";
import { Redacted } from "effect";

export const ACCOUNT = "123456";
/** Every OSS request goes to this bucket, unless its scenario names another one. */
export const BUCKET = "audit-bucket";
/** @param {string} text */
const md5 = (text) => createHash("md5").update(text).digest("base64");

/** The parameters to send with every RPC operation, and how they look in the body. */
export const RPC = {
  params: { Id: "audit id", Text: "a+b=c&d*~" },
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: "Id=audit%20id&Text=a%2Bb%3Dc%26d%2A~",
};

/**
 * Parameters as the body of an RPC request has them: in alphabetical order and with every
 * character encoded that RFC 3986 reserves. `{uuid}` stays, for a random ID, and so do
 * `{region}` and `{hashes}`, for the end of the name of a policy.
 * @param {Record<string, string | number | boolean>} parameters
 */
const form = (parameters) =>
  Object.entries(parameters)
    .toSorted(([a], [b]) => (a < b ? -1 : 1))
    .map(
      ([name, value]) =>
        `${name}=${encodeURIComponent(value).replaceAll(
          /[!'()*]/g,
          (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
        )}`,
    )
    .join("&")
    .replaceAll(/%7B(uuid|region|hashes)%7D/g, "{$1}");
/** An RPC request with its whole body. @param {string} action @param {Parameters<typeof form>[0]} parameters */
const rpc = (action, parameters) => `${action} POST /?Format=JSON ${form(parameters)}`;

/** Keys that are there before the first scenario. */
export const KEY = "key-audit";
/** The receipt of a message that waits in the queue of the scenarios. */
export const RECEIPT = "1-ZWNo+/1==";
const MADE_KEY = "key-{uuid}";
const QUEUES = `${ACCOUNT}.mns.{region}.aliyuncs.com/queues`;
const TOPICS = `${ACCOUNT}.mns.{region}.aliyuncs.com/topics`;
const LOGS = "{region}.log.aliyuncs.com";
/** @param {string} root @param {string} content */
const mnsXml = (root, content) =>
  `<?xml version="1.0" encoding="UTF-8"?><${root} xmlns="http://mns.aliyuncs.com/doc/v1/">${content}</${root}>`;
/** @param {string} body */
const pem = (body) => `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`;
const PRIVATE_KEY = "-----BEGIN PRIVATE KEY-----\nbXkga2V5+/==\n-----END PRIVATE KEY-----\n";
const TOKENS = [...("," + " '\";=()[]{}?@&<>/:\n\t\r")];
const inInstance = { InstanceId: "cri-audit" };
const inFunction = { functionName: "audit" };
const FUNCTION = "/2023-03-30/functions/audit";
/** The names of the role of an event source, and of its policy, which says what it allows. */
const EVENT_ROLE = "audit-audit-role-audit-";
const EVENT_POLICY = "audit-audit-bindings-audit-{hashes}";

/** What is in the network of every scenario from the start. The ID comes first. */
export const NETWORK = [
  { VpcId: "vpc-audit", VpcName: "", CidrBlock: "10.0.0.0/8", Status: "Available" },
  ...["vsw-audit", "vsw-other"].map((VSwitchId, n) => ({
    VSwitchId,
    VSwitchName: "",
    VpcId: "vpc-audit",
    ZoneId: "audit-zone",
    CidrBlock: `10.0.${n}.0/24`,
    Status: "Available",
  })),
  ...["eip-audit", "eip-other", "eip-one", "eip-two"].map((AllocationId, n) => ({
    AllocationId,
    IpAddress: `198.51.100.${199 + n}`,
    Bandwidth: "5",
    InternetChargeType: "PayByBandwidth",
    ChargeType: "PostPaid",
    InstanceId: n > 1 ? "ngw-audit" : "",
    Status: n > 1 ? "InUse" : "Available",
    Tags: [],
  })),
  {
    NatGatewayId: "ngw-audit",
    VpcId: "vpc-audit",
    VSwitchId: "vsw-audit",
    NetworkType: "internet",
    SnatTableIds: ["stb-audit"],
    ForwardTableIds: ["ftb-audit"],
    Status: "Available",
    Tags: [],
  },
  {
    RouteTableId: "vtb-audit",
    VpcId: "vpc-audit",
    RouteTableType: "Custom",
    VSwitchIds: [],
    Status: "Available",
    Tags: [],
  },
];
const inRegion = { RegionId: "{region}" };
const inVpc = { vpcId: "vpc-audit" };
const inSwitch = { ...inVpc, vSwitchId: "vsw-audit" };
/** The tag by which a resource with an ID in place of a name finds itself again. */
const ownedBy = (instanceId) => ({
  "Tag.1.Key": "alchemy:instance",
  "Tag.1.Value": instanceId,
});
const [OWNED, OWNED_FULL] = ["audit", "audit-full"].map(ownedBy);
/** The most that the lists of these services have on a page. */
const PAGE = { PageNumber: 1, PageSize: 50 };
/** The token of a deletion, which is the same for every attempt. */
const DELETION = createHash("sha256").update("deleteaudit").digest("hex");
const RULE = { ipProtocol: "tcp", portRange: "443/443", sourceCidrIp: "10.0.0.0/8" };
const PERMISSION = {
  IpProtocol: "tcp",
  PortRange: "443/443",
  SourceCidrIp: "10.0.0.0/8",
  Priority: 1,
};
const inGroup = { ...inRegion, SecurityGroupId: "sg-1" };
/** A NAT gateway of the current kind, which is billed by what goes through it. */
const ENHANCED = {
  VpcId: "vpc-audit",
  VSwitchId: "vsw-audit",
  NatType: "Enhanced",
  InstanceChargeType: "PostPaid",
  InternetChargeType: "PayByLcu",
  ClientToken: "{uuid}",
};
const onGateway = {
  ...inRegion,
  InstanceId: "ngw-1",
  InstanceType: "Nat",
  ClientToken: "{uuid}",
};
const inTable = { ...inRegion, SnatTableId: "stb-audit" };
const withTable = { ...inRegion, RouteTableId: "vtb-1", ClientToken: "{uuid}" };
const inRoutes = { ...inRegion, RouteTableId: "vtb-audit", MaxResult: 100 };
/** The route to the first NAT gateway of the scenarios came with the gateway itself. */
const ROUTE = "rte-2";
/**
 * Every resource: the properties to create it with and what an update changes.
 * With a read and a delete they send each operation of the resource, and those
 * are the ones in `sends`, in any order and number. With `bodies` they also say what is in
 * the body of each, where `{uuid}` stands for a random ID. `update` may have several steps,
 * and with `revive` the resource is deployed again after its deletion. Text behind the ID
 * says what is special about a scenario.
 * @type {Record<string, {
 *   instanceId?: string, create: object, update: object | object[], revive?: true, bodies?: true, sends: string[],
 * }>}
 */
export const RESOURCES = {
  "Aliyun.FC.Function": {
    create: {
      ...inFunction,
      runtime: "nodejs22",
      handler: "index.handler",
      code: { zipFile: "UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==" },
      tags: { old: "1" },
    },
    update: { tags: { new: "2" } },
    sends: [
      "CreateFunction POST /2023-03-30/functions",
      `GetFunction GET ${FUNCTION}`,
      `UpdateFunction PUT ${FUNCTION}`,
      `DeleteFunction DELETE ${FUNCTION}`,
      "ListPolicies POST /?Format=JSON",
      "ListPoliciesForRole POST /?Format=JSON",
      "TagResources POST /2023-03-30/tags-v2",
      "UntagResources DELETE /2023-03-30/tags-v2?ResourceId=%5B%22acs%3Afc%3A{region}%3A123456%3Afunctions%2Faudit%22%5D&ResourceType=function&TagKey=%5B%22old%22%5D",
    ],
  },
  "Aliyun.FC.Alias": {
    create: { ...inFunction, aliasName: "live", versionId: "1" },
    update: { versionId: "2" },
    sends: [
      `CreateAlias POST ${FUNCTION}/aliases`,
      `GetAlias GET ${FUNCTION}/aliases/live`,
      `UpdateAlias PUT ${FUNCTION}/aliases/live`,
      `DeleteAlias DELETE ${FUNCTION}/aliases/live`,
    ],
  },
  "Aliyun.FC.Trigger": {
    create: {
      ...inFunction,
      triggerName: "cron",
      triggerType: "timer",
      cronExpression: "@every 1h",
      payload: "",
    },
    update: { cronExpression: "@every 2h" },
    sends: [
      `CreateTrigger POST ${FUNCTION}/triggers`,
      `GetTrigger GET ${FUNCTION}/triggers/cron`,
      `UpdateTrigger PUT ${FUNCTION}/triggers/cron`,
      `DeleteTrigger DELETE ${FUNCTION}/triggers/cron`,
    ],
  },
  "Aliyun.FC.AsyncInvokeConfig": {
    create: { ...inFunction, maxAsyncRetryAttempts: 1 },
    update: { maxAsyncRetryAttempts: 2 },
    sends: [
      `GetAsyncInvokeConfig GET ${FUNCTION}/async-invoke-config?qualifier=LATEST`,
      `PutAsyncInvokeConfig PUT ${FUNCTION}/async-invoke-config?qualifier=LATEST`,
      `DeleteAsyncInvokeConfig DELETE ${FUNCTION}/async-invoke-config?qualifier=LATEST`,
    ],
  },
  "Aliyun.FC.ConcurrencyConfig": {
    create: { ...inFunction, reservedConcurrency: 1 },
    update: { reservedConcurrency: 2 },
    sends: [
      `GetConcurrencyConfig GET ${FUNCTION}/concurrency`,
      `PutConcurrencyConfig PUT ${FUNCTION}/concurrency`,
      `DeleteConcurrencyConfig DELETE ${FUNCTION}/concurrency`,
    ],
  },
  "Aliyun.FC.CustomDomain": {
    create: { domainName: "audit.example.com", protocol: "HTTP", routeConfig: { routes: [] } },
    update: { protocol: "HTTP" },
    sends: [
      "CreateCustomDomain POST /2023-03-30/custom-domains",
      "GetCustomDomain GET /2023-03-30/custom-domains/audit.example.com",
      "UpdateCustomDomain PUT /2023-03-30/custom-domains/audit.example.com",
      "DeleteCustomDomain DELETE /2023-03-30/custom-domains/audit.example.com",
    ],
  },
  "Aliyun.OSS.Bucket": {
    create: {
      bucketName: BUCKET,
      tags: { a: "b" },
      cors: [{ allowedOrigins: ["*"], allowedMethods: ["GET"] }],
      lifecycle: [{ id: "old", prefix: "logs/", days: 1 }],
      forceDestroy: true,
    },
    update: { cors: [], lifecycle: [], tags: {} },
    sends: [
      "PutBucket PUT /",
      "GetBucketInfo GET /?bucketInfo",
      "PutBucketAcl PUT /?acl",
      "PutBucketEncryption PUT /?encryption",
      "GetBucketPublicAccessBlock GET /?publicAccessBlock",
      "PutBucketPublicAccessBlock PUT /?publicAccessBlock",
      "GetBucketCors GET /?cors",
      "PutBucketCors PUT /?cors",
      "DeleteBucketCors DELETE /?cors",
      "GetBucketLifecycle GET /?lifecycle",
      "PutBucketLifecycle PUT /?lifecycle",
      "DeleteBucketLifecycle DELETE /?lifecycle",
      "GetBucketTagging GET /?tagging",
      "PutBucketTagging PUT /?tagging",
      "DeleteBucketTagging DELETE /?tagging",
      // `forceDestroy` empties the bucket.
      "ListObjectsV2 GET /?list-type=2&prefix",
      "DeleteMultipleObjects POST /?delete",
      "DeleteBucket DELETE /",
    ],
  },
  "Aliyun.OSS.BucketObject": {
    create: { bucket: BUCKET, key: "a folder/one.txt", body: "one" },
    update: { body: "two", metadata: { by: "audit" } },
    sends: [
      "PutObject PUT /a%20folder/one.txt",
      "HeadObject HEAD /a%20folder/one.txt",
      "DeleteObject DELETE /a%20folder/one.txt",
    ],
  },
  "Aliyun.OSS.BucketPolicy": {
    create: {
      bucket: BUCKET,
      policy: {
        Version: "1",
        Statement: [
          {
            Effect: "Allow",
            Principal: [ACCOUNT],
            Action: "oss:GetObject",
            Resource: `acs:oss:*:${ACCOUNT}:${BUCKET}/*`,
          },
        ],
      },
    },
    update: {},
    sends: [
      "GetBucketPolicy GET /?policy",
      "PutBucketPolicy PUT /?policy",
      "DeleteBucketPolicy DELETE /?policy",
    ],
  },
  "Aliyun.KMS.Key": {
    create: { description: "one" },
    update: [{ description: "two & more", enabled: false }, { enabled: true }],
    revive: true,
    bodies: true,
    sends: [
      rpc("ListKeys", {
        Filters:
          '[{"Key":"TagKey","Values":["alchemy:instance"]},{"Key":"TagValue","Values":["audit"]}]',
        PageNumber: 1,
        PageSize: 100,
      }),
      rpc("CreateKey", {
        Description: "one",
        Tags: '[{"TagKey":"alchemy:instance","TagValue":"audit"}]',
      }),
      rpc("DescribeKey", { KeyId: MADE_KEY }),
      rpc("UpdateKeyDescription", { KeyId: MADE_KEY, Description: "two & more" }),
      rpc("DisableKey", { KeyId: MADE_KEY }),
      rpc("EnableKey", { KeyId: MADE_KEY }),
      rpc("ScheduleKeyDeletion", { KeyId: MADE_KEY, PendingWindowInDays: 30 }),
      rpc("CancelKeyDeletion", { KeyId: MADE_KEY }),
    ],
  },
  "Aliyun.KMS.Key with every property": {
    // Or it would find the key of the first scenario.
    instanceId: "audit-full",
    create: {
      keySpec: "RSA_2048",
      keyUsage: "ENCRYPT/DECRYPT",
      origin: "EXTERNAL",
      dkmsInstanceId: "kst-audit",
      pendingWindowInDays: 7,
    },
    update: {},
    bodies: true,
    sends: [
      rpc("ListKeys", {
        Filters:
          '[{"Key":"TagKey","Values":["alchemy:instance"]},{"Key":"TagValue","Values":["audit-full"]}]',
        PageNumber: 1,
        PageSize: 100,
      }),
      rpc("CreateKey", {
        Description: "",
        KeySpec: "RSA_2048",
        KeyUsage: "ENCRYPT/DECRYPT",
        Origin: "EXTERNAL",
        DKMSInstanceId: "kst-audit",
        Tags: '[{"TagKey":"alchemy:instance","TagValue":"audit-full"}]',
      }),
      rpc("DescribeKey", { KeyId: MADE_KEY }),
      rpc("ScheduleKeyDeletion", { KeyId: MADE_KEY, PendingWindowInDays: 7 }),
    ],
  },
  "Aliyun.KMS.Alias": {
    create: { aliasName: "alias/audit", keyId: KEY },
    update: { keyId: "key-other" },
    bodies: true,
    sends: [
      rpc("ListAliases", { PageNumber: 1, PageSize: 100 }),
      rpc("CreateAlias", { AliasName: "alias/audit", KeyId: KEY }),
      rpc("UpdateAlias", { AliasName: "alias/audit", KeyId: "key-other" }),
      rpc("DeleteAlias", { AliasName: "alias/audit" }),
    ],
  },
  "Aliyun.KMS.Secret": {
    create: { secretName: "audit/one", secretData: Redacted.make("a+b=c&d") },
    update: [{ secretData: Redacted.make("new") }, { description: "two" }],
    revive: true,
    bodies: true,
    sends: [
      rpc("DescribeSecret", { SecretName: "audit/one" }),
      rpc("CreateSecret", {
        SecretName: "audit/one",
        VersionId: "{uuid}",
        SecretData: "a+b=c&d",
        SecretDataType: "text",
        Description: "",
      }),
      rpc("GetSecretValue", { SecretName: "audit/one" }),
      rpc("PutSecretValue", {
        SecretName: "audit/one",
        VersionId: "{uuid}",
        SecretData: "new",
        SecretDataType: "text",
      }),
      rpc("UpdateSecret", { SecretName: "audit/one", Description: "two" }),
      rpc("DeleteSecret", { SecretName: "audit/one", RecoveryWindowInDays: 30 }),
      rpc("RestoreSecret", { SecretName: "audit/one" }),
    ],
  },
  "Aliyun.KMS.Secret with every property": {
    create: {
      secretName: "audit/two",
      secretData: Redacted.make("dGV4dA=="),
      secretDataType: "binary",
      description: "one",
      encryptionKeyId: KEY,
      dkmsInstanceId: "kst-audit",
      // A forced deletion has no window.
      recoveryWindowInDays: 7,
      forceDeleteWithoutRecovery: true,
    },
    update: {},
    bodies: true,
    sends: [
      rpc("DescribeSecret", { SecretName: "audit/two" }),
      rpc("CreateSecret", {
        SecretName: "audit/two",
        VersionId: "{uuid}",
        SecretData: "dGV4dA==",
        SecretDataType: "binary",
        Description: "one",
        EncryptionKeyId: KEY,
        DKMSInstanceId: "kst-audit",
      }),
      rpc("GetSecretValue", { SecretName: "audit/two" }),
      rpc("DeleteSecret", { SecretName: "audit/two", ForceDeleteWithoutRecovery: true }),
    ],
  },
  "Aliyun.MNS.Queue": {
    create: { queueName: "audit" },
    update: {
      delaySeconds: 1,
      maximumMessageSize: 1024,
      messageRetentionPeriod: 60,
      visibilityTimeout: 2,
      pollingWaitSeconds: 3,
      loggingEnabled: true,
    },
    bodies: true,
    sends: [
      `GetQueueAttributes GET ${QUEUES}/audit`,
      `CreateQueue PUT ${QUEUES}/audit ${mnsXml("Queue", "<DelaySeconds>0</DelaySeconds><MaximumMessageSize>65536</MaximumMessageSize><MessageRetentionPeriod>345600</MessageRetentionPeriod><VisibilityTimeout>30</VisibilityTimeout><PollingWaitSeconds>0</PollingWaitSeconds><LoggingEnabled>False</LoggingEnabled>")}`,
      `SetQueueAttributes PUT ${QUEUES}/audit?metaoverride=true ${mnsXml("Queue", "<DelaySeconds>1</DelaySeconds><MaximumMessageSize>1024</MaximumMessageSize><MessageRetentionPeriod>60</MessageRetentionPeriod><VisibilityTimeout>2</VisibilityTimeout><PollingWaitSeconds>3</PollingWaitSeconds><LoggingEnabled>True</LoggingEnabled>")}`,
      `DeleteQueue DELETE ${QUEUES}/audit`,
    ],
  },
  "Aliyun.MNS.Topic": {
    create: { topicName: "audit" },
    update: { maximumMessageSize: 1024, loggingEnabled: true },
    bodies: true,
    sends: [
      `GetTopicAttributes GET ${TOPICS}/audit`,
      `CreateTopic PUT ${TOPICS}/audit ${mnsXml("Topic", "<MaximumMessageSize>65536</MaximumMessageSize><LoggingEnabled>False</LoggingEnabled>")}`,
      `SetTopicAttributes PUT ${TOPICS}/audit?metaoverride=true ${mnsXml("Topic", "<MaximumMessageSize>1024</MaximumMessageSize><LoggingEnabled>True</LoggingEnabled>")}`,
      `DeleteTopic DELETE ${TOPICS}/audit`,
    ],
  },
  "Aliyun.MNS.Subscription": {
    create: {
      topicName: "audit-topic",
      subscriptionName: "audit",
      endpoint: "http://audit.example.com/a?b=c&d",
    },
    update: { notifyStrategy: "EXPONENTIAL_DECAY_RETRY" },
    bodies: true,
    sends: [
      `GetSubscriptionAttributes GET ${TOPICS}/audit-topic/subscriptions/audit`,
      `Subscribe PUT ${TOPICS}/audit-topic/subscriptions/audit ${mnsXml("Subscription", "<Endpoint>http://audit.example.com/a?b=c&amp;d</Endpoint><NotifyStrategy>BACKOFF_RETRY</NotifyStrategy><NotifyContentFormat>XML</NotifyContentFormat>")}`,
      `SetSubscriptionAttributes PUT ${TOPICS}/audit-topic/subscriptions/audit?metaoverride=true ${mnsXml("Subscription", "<NotifyStrategy>EXPONENTIAL_DECAY_RETRY</NotifyStrategy>")}`,
      `Unsubscribe DELETE ${TOPICS}/audit-topic/subscriptions/audit`,
    ],
  },
  "Aliyun.MNS.Subscription with every property": {
    create: {
      topicName: "audit-topic",
      subscriptionName: "audit-full",
      endpoint: "acs:mns:cn-hongkong:123456:queues/audit-queue",
      filterTag: "created",
      notifyStrategy: "EXPONENTIAL_DECAY_RETRY",
      notifyContentFormat: "SIMPLIFIED",
    },
    update: { notifyStrategy: "BACKOFF_RETRY" },
    bodies: true,
    sends: [
      `GetSubscriptionAttributes GET ${TOPICS}/audit-topic/subscriptions/audit-full`,
      `Subscribe PUT ${TOPICS}/audit-topic/subscriptions/audit-full ${mnsXml("Subscription", "<Endpoint>acs:mns:cn-hongkong:123456:queues/audit-queue</Endpoint><FilterTag>created</FilterTag><NotifyStrategy>EXPONENTIAL_DECAY_RETRY</NotifyStrategy><NotifyContentFormat>SIMPLIFIED</NotifyContentFormat>")}`,
      `SetSubscriptionAttributes PUT ${TOPICS}/audit-topic/subscriptions/audit-full?metaoverride=true ${mnsXml("Subscription", "<NotifyStrategy>BACKOFF_RETRY</NotifyStrategy>")}`,
      `Unsubscribe DELETE ${TOPICS}/audit-topic/subscriptions/audit-full`,
    ],
  },
  "Aliyun.SLS.Project": {
    create: { projectName: "audit" },
    update: { description: "two" },
    bodies: true,
    sends: [
      `GetProject GET audit.${LOGS}/`,
      `CreateProject POST ${LOGS}/ {"projectName":"audit","description":""}`,
      `UpdateProject PUT audit.${LOGS}/ {"description":"two"}`,
      `DeleteProject DELETE audit.${LOGS}/`,
    ],
  },
  "Aliyun.SLS.Project with every property": {
    create: {
      projectName: "audit-full",
      description: "one",
      dataRedundancyType: "ZRS",
      forceDelete: true,
    },
    update: { description: "two" },
    bodies: true,
    sends: [
      `GetProject GET audit-full.${LOGS}/`,
      `CreateProject POST ${LOGS}/ {"projectName":"audit-full","description":"one","dataRedundancyType":"ZRS"}`,
      `UpdateProject PUT audit-full.${LOGS}/ {"description":"two"}`,
      `DeleteProject DELETE audit-full.${LOGS}/?forceDelete=true`,
    ],
  },
  "Aliyun.SLS.Logstore": {
    create: { projectName: "audit-project", logstoreName: "audit" },
    update: {
      ttl: 90,
      hotTtl: 30,
      infrequentAccessTtl: 60,
      autoSplit: true,
      maxSplitShard: 8,
      mode: "query",
      enableTracking: true,
      appendMeta: true,
    },
    bodies: true,
    sends: [
      `GetLogStore GET audit-project.${LOGS}/logstores/audit`,
      `CreateLogStore POST audit-project.${LOGS}/logstores {"logstoreName":"audit","ttl":30,"autoSplit":false,"maxSplitShard":64,"mode":"standard","enable_tracking":false,"appendMeta":false,"shardCount":2}`,
      `UpdateLogStore PUT audit-project.${LOGS}/logstores/audit {"logstoreName":"audit","ttl":90,"hot_ttl":30,"infrequentAccessTTL":60,"autoSplit":true,"maxSplitShard":8,"mode":"query","enable_tracking":true,"appendMeta":true}`,
      `DeleteLogStore DELETE audit-project.${LOGS}/logstores/audit`,
    ],
  },
  "Aliyun.SLS.Index": {
    create: { projectName: "audit-project", logstoreName: "audit-bare", line: {} },
    update: {
      line: { token: [","], caseSensitive: true, chinese: true, includeKeys: ["level"] },
      keys: {
        level: { type: "text", alias: "severity", token: [";"] },
        took: { type: "long", docValue: false },
      },
      maxTextLen: 64,
    },
    bodies: true,
    sends: [
      `GetIndex GET audit-project.${LOGS}/logstores/audit-bare/index`,
      `CreateIndex POST audit-project.${LOGS}/logstores/audit-bare/index {"line":{"token":${JSON.stringify(TOKENS)},"caseSensitive":false,"chn":false},"max_text_len":2048}`,
      `UpdateIndex PUT audit-project.${LOGS}/logstores/audit-bare/index {"line":{"token":[","],"caseSensitive":true,"chn":true,"include_keys":["level"]},"keys":{"level":{"type":"text","token":[";"],"caseSensitive":false,"chn":false,"alias":"severity","doc_value":true},"took":{"type":"long","alias":"","doc_value":false}},"max_text_len":64}`,
      `DeleteIndex DELETE audit-project.${LOGS}/logstores/audit-bare/index`,
    ],
  },
  "Aliyun.CAS.Certificate": {
    create: {
      certName: "audit",
      certificate: pem("b25l"),
      privateKey: Redacted.make(PRIVATE_KEY),
    },
    // CAS changes no certificate, so the new one takes the place of the old one.
    update: { certificate: pem("dHdv") },
    bodies: true,
    sends: [
      rpc("ListUserCertificateOrder", { OrderType: "UPLOAD", CurrentPage: 1, ShowSize: 50 }),
      ...["b25l", "dHdv"].map((body) =>
        rpc("UploadUserCertificate", {
          Name: "audit",
          Cert: pem(body),
          Key: PRIVATE_KEY,
          ClientToken: "{uuid}",
        }),
      ),
      ...[1, 2].flatMap((id) => [
        rpc("GetUserCertificateDetail", { CertId: id }),
        rpc("DeleteUserCertificate", { CertId: id }),
      ]),
    ],
  },
  "Aliyun.CR.Namespace": {
    create: { instanceId: "cri-audit", namespaceName: "audit" },
    update: { autoCreateRepo: true, defaultRepoType: "PUBLIC" },
    bodies: true,
    sends: [
      rpc("GetNamespace", { ...inInstance, NamespaceName: "audit" }),
      rpc("CreateNamespace", {
        ...inInstance,
        NamespaceName: "audit",
        AutoCreateRepo: false,
        DefaultRepoType: "PRIVATE",
      }),
      rpc("UpdateNamespace", {
        ...inInstance,
        NamespaceName: "audit",
        AutoCreateRepo: true,
        DefaultRepoType: "PUBLIC",
      }),
      rpc("DeleteNamespace", { ...inInstance, NamespaceName: "audit" }),
    ],
  },
  "Aliyun.CR.Repository": {
    create: { instanceId: "cri-audit", namespaceName: "audit-space", repoName: "audit" },
    update: { repoType: "PUBLIC", summary: "two", detail: "# Two", tagImmutability: true },
    bodies: true,
    sends: [
      rpc("GetRepository", {
        ...inInstance,
        RepoNamespaceName: "audit-space",
        RepoName: "audit",
      }),
      rpc("CreateRepository", {
        ...inInstance,
        RepoNamespaceName: "audit-space",
        RepoName: "audit",
        RepoType: "PRIVATE",
        Summary: "audit",
        Detail: "",
        TagImmutability: false,
      }),
      rpc("UpdateRepository", {
        ...inInstance,
        RepoId: "crr-1",
        RepoType: "PUBLIC",
        Summary: "two",
        Detail: "# Two",
        TagImmutability: true,
      }),
      rpc("DeleteRepository", { ...inInstance, RepoId: "crr-1" }),
    ],
  },
  "Aliyun.OSS.BucketEventSource": {
    create: {
      bucket: { bucketName: BUCKET },
      function: inFunction,
      events: ["oss:ObjectRemoved:DeleteObject", "oss:ObjectCreated:*"],
      prefix: "in/",
      triggerName: "uploads",
    },
    update: { events: ["oss:ObjectCreated:PutObject"], suffix: ".png", qualifier: "live" },
    bodies: true,
    sends: [
      `GetTrigger GET ${FUNCTION}/triggers/uploads`,
      `CreateTrigger POST ${FUNCTION}/triggers ${JSON.stringify({
        description: "Created by Alchemy",
        qualifier: "LATEST",
        invocationRole: `acs:ram::${ACCOUNT}:role/${EVENT_ROLE}`,
        triggerConfig:
          '{"events":["oss:ObjectCreated:*","oss:ObjectRemoved:DeleteObject"],"filter":{"key":{"prefix":"in/","suffix":""}}}',
        triggerName: "uploads",
        triggerType: "oss",
        sourceArn: `acs:oss:{region}:${ACCOUNT}:${BUCKET}`,
      })}`,
      `UpdateTrigger PUT ${FUNCTION}/triggers/uploads ${JSON.stringify({
        description: "Created by Alchemy",
        qualifier: "live",
        invocationRole: `acs:ram::${ACCOUNT}:role/${EVENT_ROLE}`,
        triggerConfig:
          '{"events":["oss:ObjectCreated:PutObject"],"filter":{"key":{"prefix":"in/","suffix":".png"}}}',
      })}`,
      `DeleteTrigger DELETE ${FUNCTION}/triggers/uploads`,
      rpc("GetRole", { RoleName: EVENT_ROLE }),
      rpc("CreateRole", {
        RoleName: EVENT_ROLE,
        Description: "Created by Alchemy for the events of one Object Storage Service bucket",
        AssumeRolePolicyDocument:
          '{"Statement":[{"Action":["sts:AssumeRole"],"Effect":"Allow","Principal":{"Service":["oss.aliyuncs.com"]}}],"Version":"1"}',
      }),
      rpc("GetPolicy", { PolicyName: EVENT_POLICY, PolicyType: "Custom" }),
      rpc("CreatePolicy", {
        PolicyName: EVENT_POLICY,
        PolicyDocument: `{"Statement":[{"Action":["fc:InvokeFunction"],"Effect":"Allow","Resource":["acs:fc:{region}:${ACCOUNT}:functions/audit"]}],"Version":"1"}`,
      }),
      rpc("AttachPolicyToRole", {
        RoleName: EVENT_ROLE,
        PolicyName: EVENT_POLICY,
        PolicyType: "Custom",
      }),
      rpc("ListPoliciesForRole", { RoleName: EVENT_ROLE }),
      rpc("ListPolicyVersions", { PolicyName: EVENT_POLICY, PolicyType: "Custom" }),
      rpc("DetachPolicyFromRole", {
        RoleName: EVENT_ROLE,
        PolicyName: EVENT_POLICY,
        PolicyType: "Custom",
      }),
      rpc("DeletePolicy", { PolicyName: EVENT_POLICY }),
      rpc("DeleteRole", { RoleName: EVENT_ROLE }),
      rpc("ListPolicies", { PolicyType: "Custom", MaxItems: 1000 }),
    ],
  },
  "Aliyun.VPC.Vpc": {
    create: { name: "one", cidrBlock: "10.0.0.0/16" },
    update: { name: "two", description: "of the audit" },
    bodies: true,
    sends: [
      rpc("CreateVpc", {
        ...inRegion,
        VpcName: "one",
        Description: "",
        CidrBlock: "10.0.0.0/16",
        ClientToken: "audit",
      }),
      rpc("DescribeVpcs", { ...inRegion, VpcId: "vpc-1" }),
      rpc("ModifyVpcAttribute", {
        ...inRegion,
        VpcId: "vpc-1",
        VpcName: "two",
        Description: "of the audit",
      }),
      rpc("DeleteVpc", { ...inRegion, VpcId: "vpc-1", ClientToken: DELETION }),
    ],
  },
  "Aliyun.VPC.VSwitch": {
    create: { name: "one", ...inVpc, zoneId: "audit-zone", cidrBlock: "10.0.9.0/24" },
    update: { name: "two", description: "of the audit" },
    bodies: true,
    sends: [
      rpc("CreateVSwitch", {
        ...inRegion,
        VpcId: "vpc-audit",
        ZoneId: "audit-zone",
        VSwitchName: "one",
        Description: "",
        CidrBlock: "10.0.9.0/24",
        ClientToken: "audit",
      }),
      rpc("DescribeVSwitches", { ...inRegion, VSwitchId: "vsw-1" }),
      rpc("ModifyVSwitchAttribute", {
        ...inRegion,
        VSwitchId: "vsw-1",
        VSwitchName: "two",
        Description: "of the audit",
      }),
      rpc("DeleteVSwitch", { ...inRegion, VSwitchId: "vsw-1" }),
    ],
  },
  "Aliyun.VPC.SecurityGroup": {
    create: { name: "one", ...inVpc, ingress: [RULE] },
    update: { name: "two", description: "of the audit", ingress: [{ ...RULE, policy: "drop" }] },
    bodies: true,
    sends: [
      rpc("CreateSecurityGroup", {
        ...inRegion,
        VpcId: "vpc-audit",
        SecurityGroupName: "one",
        Description: "",
        ClientToken: "audit",
      }),
      rpc("DescribeSecurityGroups", { ...inRegion, SecurityGroupIds: '["sg-1"]' }),
      rpc("DescribeSecurityGroupAttribute", inGroup),
      rpc("ModifySecurityGroupAttribute", {
        ...inGroup,
        SecurityGroupName: "two",
        Description: "of the audit",
      }),
      rpc("AuthorizeSecurityGroup", { ...inGroup, ...PERMISSION, Policy: "accept" }),
      rpc("AuthorizeSecurityGroup", { ...inGroup, ...PERMISSION, Policy: "drop" }),
      rpc("RevokeSecurityGroup", { ...inGroup, ...PERMISSION, Policy: "accept" }),
      rpc("DeleteSecurityGroup", { ...inGroup, ClientToken: DELETION }),
    ],
  },
  "Aliyun.VPC.Eip": {
    create: { name: "one" },
    update: { name: "two", description: "of the audit", bandwidth: 10 },
    bodies: true,
    sends: [
      rpc("DescribeEipAddresses", { ...inRegion, ...OWNED, ...PAGE }),
      rpc("AllocateEipAddress", {
        ...inRegion,
        ...OWNED,
        Name: "one",
        Bandwidth: 5,
        InstanceChargeType: "PostPaid",
        InternetChargeType: "PayByBandwidth",
        ISP: "BGP",
        ClientToken: "{uuid}",
      }),
      rpc("DescribeEipAddresses", { ...inRegion, AllocationId: "eip-1", ...PAGE }),
      rpc("ModifyEipAddressAttribute", {
        ...inRegion,
        AllocationId: "eip-1",
        Name: "two",
        Description: "of the audit",
        Bandwidth: 10,
      }),
      rpc("ReleaseEipAddress", { ...inRegion, AllocationId: "eip-1" }),
    ],
  },
  "Aliyun.VPC.Eip with every property": {
    instanceId: "audit-full",
    create: {
      name: "full",
      description: "one",
      bandwidth: 200,
      internetChargeType: "PayByTraffic",
      isp: "BGP_PRO",
    },
    update: { description: undefined },
    bodies: true,
    sends: [
      rpc("DescribeEipAddresses", { ...inRegion, ...OWNED_FULL, ...PAGE }),
      rpc("AllocateEipAddress", {
        ...inRegion,
        ...OWNED_FULL,
        Name: "full",
        Description: "one",
        Bandwidth: 200,
        InstanceChargeType: "PostPaid",
        InternetChargeType: "PayByTraffic",
        ISP: "BGP_PRO",
        ClientToken: "{uuid}",
      }),
      rpc("DescribeEipAddresses", { ...inRegion, AllocationId: "eip-2", ...PAGE }),
      rpc("ModifyEipAddressAttribute", {
        ...inRegion,
        AllocationId: "eip-2",
        Name: "full",
        Description: "",
        Bandwidth: 200,
      }),
      rpc("ReleaseEipAddress", { ...inRegion, AllocationId: "eip-2" }),
    ],
  },
  "Aliyun.VPC.NatGateway": {
    create: { name: "one", ...inSwitch, allocationIds: ["eip-audit"] },
    update: {
      name: "two",
      description: "of the audit",
      eipBindMode: "NAT",
      allocationIds: ["eip-other"],
    },
    bodies: true,
    sends: [
      rpc("DescribeNatGateways", { ...inRegion, ...OWNED, ...PAGE }),
      rpc("CreateNatGateway", {
        ...inRegion,
        ...OWNED,
        ...ENHANCED,
        Name: "one",
        NetworkType: "internet",
        EipBindMode: "MULTI_BINDED",
      }),
      rpc("DescribeNatGateways", { ...inRegion, NatGatewayId: "ngw-1", ...PAGE }),
      rpc("ModifyNatGatewayAttribute", {
        ...inRegion,
        NatGatewayId: "ngw-1",
        Name: "two",
        Description: "of the audit",
        EipBindMode: "NAT",
      }),
      ...["eip-audit", "eip-other"].flatMap((AllocationId) => [
        rpc("DescribeEipAddresses", { ...inRegion, AllocationId, ...PAGE }),
        rpc("AssociateEipAddress", { ...onGateway, AllocationId }),
        rpc("UnassociateEipAddress", { ...onGateway, AllocationId }),
      ]),
      rpc("DeleteNatGateway", { ...inRegion, NatGatewayId: "ngw-1" }),
    ],
  },
  "Aliyun.VPC.NatGateway between private networks": {
    instanceId: "audit-private",
    create: { name: "private", description: "one", ...inSwitch, networkType: "intranet" },
    update: { forceDelete: true },
    bodies: true,
    sends: [
      rpc("DescribeNatGateways", { ...inRegion, ...ownedBy("audit-private"), ...PAGE }),
      rpc("CreateNatGateway", {
        ...inRegion,
        ...ownedBy("audit-private"),
        ...ENHANCED,
        Name: "private",
        Description: "one",
        NetworkType: "intranet",
      }),
      rpc("DescribeNatGateways", { ...inRegion, NatGatewayId: "ngw-2", ...PAGE }),
      rpc("DeleteNatGateway", { ...inRegion, NatGatewayId: "ngw-2", Force: true }),
    ],
  },
  "Aliyun.VPC.SnatEntry": {
    create: {
      name: "one",
      snatTableId: "stb-audit",
      sourceVSwitchId: "vsw-audit",
      snatIps: ["198.51.100.201"],
    },
    update: { name: "two", snatIps: ["198.51.100.201", "198.51.100.202"], eipAffinity: true },
    bodies: true,
    sends: [
      rpc("DescribeSnatTableEntries", { ...inTable, SourceVSwitchId: "vsw-audit", ...PAGE }),
      rpc("CreateSnatEntry", {
        ...inTable,
        SourceVSwitchId: "vsw-audit",
        SnatIp: "198.51.100.201",
        SnatEntryName: "one",
        EipAffinity: 0,
        ClientToken: "{uuid}",
      }),
      rpc("DescribeSnatTableEntries", { ...inTable, SnatEntryId: "snat-1", ...PAGE }),
      rpc("ModifySnatEntry", {
        ...inTable,
        SnatEntryId: "snat-1",
        SnatIp: "198.51.100.201,198.51.100.202",
        SnatEntryName: "two",
        EipAffinity: 1,
        ClientToken: "{uuid}",
      }),
      rpc("DeleteSnatEntry", { ...inTable, SnatEntryId: "snat-1", ClientToken: DELETION }),
    ],
  },
  "Aliyun.VPC.SnatEntry for a range": {
    create: {
      name: "range",
      snatTableId: "stb-audit",
      sourceCidr: "10.0.3.0/24",
      snatIps: ["198.51.100.201"],
      eipAffinity: true,
    },
    update: {},
    bodies: true,
    sends: [
      rpc("DescribeSnatTableEntries", { ...inTable, SourceCIDR: "10.0.3.0/24", ...PAGE }),
      rpc("CreateSnatEntry", {
        ...inTable,
        SourceCIDR: "10.0.3.0/24",
        SnatIp: "198.51.100.201",
        SnatEntryName: "range",
        EipAffinity: 1,
        ClientToken: "{uuid}",
      }),
      rpc("DescribeSnatTableEntries", { ...inTable, SnatEntryId: "snat-2", ...PAGE }),
      rpc("DeleteSnatEntry", { ...inTable, SnatEntryId: "snat-2", ClientToken: DELETION }),
    ],
  },
  "Aliyun.VPC.RouteTable": {
    create: { name: "one", ...inVpc, vSwitchIds: ["vsw-audit"] },
    update: { name: "two", description: "of the audit", vSwitchIds: ["vsw-other"] },
    bodies: true,
    sends: [
      rpc("DescribeRouteTableList", { ...inRegion, ...OWNED, ...PAGE }),
      rpc("CreateRouteTable", {
        ...inRegion,
        ...OWNED,
        VpcId: "vpc-audit",
        RouteTableName: "one",
        AssociateType: "VSwitch",
        ClientToken: "{uuid}",
      }),
      rpc("DescribeRouteTableList", { ...inRegion, RouteTableId: "vtb-1", ...PAGE }),
      rpc("ModifyRouteTableAttributes", {
        ...inRegion,
        RouteTableId: "vtb-1",
        RouteTableName: "two",
        Description: "of the audit",
      }),
      ...["vsw-audit", "vsw-other"].flatMap((VSwitchId) => [
        rpc("AssociateRouteTable", { ...withTable, VSwitchId }),
        rpc("DescribeVSwitches", { ...inRegion, VSwitchId }),
        rpc("UnassociateRouteTable", { ...withTable, VSwitchId }),
      ]),
      rpc("DeleteRouteTable", { ...inRegion, RouteTableId: "vtb-1" }),
    ],
  },
  "Aliyun.VPC.RouteEntry": {
    create: {
      name: "one",
      routeTableId: "vtb-audit",
      destinationCidrBlock: "0.0.0.0/0",
      nextHopType: "NatGateway",
      nextHopId: "ngw-audit",
    },
    update: { name: "two", description: "of the audit" },
    bodies: true,
    sends: [
      rpc("DescribeRouteEntryList", { ...inRoutes, DestinationCidrBlock: "0.0.0.0/0" }),
      rpc("CreateRouteEntry", {
        ...inRegion,
        RouteTableId: "vtb-audit",
        DestinationCidrBlock: "0.0.0.0/0",
        NextHopType: "NatGateway",
        NextHopId: "ngw-audit",
        RouteEntryName: "one",
        ClientToken: "{uuid}",
      }),
      rpc("DescribeRouteEntryList", { ...inRoutes, RouteEntryId: ROUTE }),
      rpc("ModifyRouteEntry", {
        ...inRegion,
        RouteEntryId: ROUTE,
        RouteEntryName: "two",
        Description: "of the audit",
      }),
      rpc("DeleteRouteEntry", { ...inRegion, RouteEntryId: ROUTE }),
    ],
  },
  "Aliyun.KVStore.Instance": {
    create: {
      name: "one",
      ...inSwitch,
      zoneId: "audit-zone",
      instanceClass: "redis.shard.small.ce",
      password: Redacted.make("One+two=3"),
      securityIps: ["10.0.0.0/8"],
      deletionProtection: false,
    },
    update: [
      {
        name: "two",
        instanceClass: "redis.shard.mid.ce",
        password: Redacted.make("Another&4"),
        securityIps: ["10.0.2.1", "10.0.1.0/24"],
        ssl: { enabled: true },
        deletionProtection: true,
      },
      { ssl: { enabled: false }, deletionProtection: false },
    ],
    bodies: true,
    sends: [
      rpc("DescribeInstances", { ...inRegion, ...OWNED, ...PAGE }),
      rpc("CreateInstance", {
        ...inRegion,
        ...OWNED,
        InstanceName: "one",
        Password: "One+two=3",
        InstanceClass: "redis.shard.small.ce",
        EngineVersion: "7.0",
        InstanceType: "Redis",
        NodeType: "MASTER_SLAVE",
        Port: 6379,
        ChargeType: "PostPaid",
        NetworkType: "VPC",
        VpcId: "vpc-audit",
        VSwitchId: "vsw-audit",
        ZoneId: "audit-zone",
        Token: "{uuid}",
      }),
      rpc("DescribeInstanceAttribute", { InstanceId: "r-1" }),
      rpc("ModifyInstanceSpec", {
        ...inRegion,
        InstanceId: "r-1",
        InstanceClass: "redis.shard.mid.ce",
        // Without it the API forces a change that loses something.
        ForceUpgrade: false,
        EffectiveTime: "Immediately",
        ClientToken: "{uuid}",
      }),
      rpc("DescribeSecurityIps", { InstanceId: "r-1" }),
      ...["10.0.0.0/8", "10.0.1.0/24,10.0.2.1"].map((SecurityIps) =>
        rpc("ModifySecurityIps", {
          InstanceId: "r-1",
          SecurityIps,
          SecurityIpGroupName: "default",
          ModifyMode: "Cover",
        }),
      ),
      rpc("DescribeInstanceSSL", { InstanceId: "r-1" }),
      rpc("ModifyInstanceSSL", { InstanceId: "r-1", SSLEnabled: "Enable" }),
      rpc("ModifyInstanceSSL", { InstanceId: "r-1", SSLEnabled: "Disable" }),
      rpc("ResetAccountPassword", {
        InstanceId: "r-1",
        AccountName: "r-1",
        AccountPassword: "Another&4",
      }),
      rpc("ModifyInstanceAttribute", {
        InstanceId: "r-1",
        InstanceName: "two",
        InstanceReleaseProtection: true,
      }),
      rpc("ModifyInstanceAttribute", { InstanceId: "r-1", InstanceReleaseProtection: false }),
      rpc("DeleteInstance", { InstanceId: "r-1" }),
    ],
  },
  "Aliyun.KVStore.Instance with every property": {
    instanceId: "audit-full",
    create: {
      name: "full",
      ...inSwitch,
      zoneId: "audit-zone",
      secondaryZoneId: "audit-zone-two",
      instanceClass: "redis.shard.small.ce",
      engineVersion: "6.0",
      nodeType: "STAND_ALONE",
      shardCount: 2,
      port: 6380,
      password: Redacted.make("One+two=3"),
      securityIps: ["127.0.0.1"],
      forceUpgrade: true,
      deletionProtection: false,
    },
    update: { shardCount: 4 },
    bodies: true,
    sends: [
      rpc("DescribeInstances", { ...inRegion, ...OWNED_FULL, ...PAGE }),
      rpc("CreateInstance", {
        ...inRegion,
        ...OWNED_FULL,
        InstanceName: "full",
        Password: "One+two=3",
        InstanceClass: "redis.shard.small.ce",
        EngineVersion: "6.0",
        InstanceType: "Redis",
        NodeType: "STAND_ALONE",
        ShardCount: 2,
        Port: 6380,
        ChargeType: "PostPaid",
        NetworkType: "VPC",
        VpcId: "vpc-audit",
        VSwitchId: "vsw-audit",
        ZoneId: "audit-zone",
        SecondaryZoneId: "audit-zone-two",
        Token: "{uuid}",
      }),
      rpc("DescribeInstanceAttribute", { InstanceId: "r-2" }),
      rpc("ModifyInstanceSpec", {
        ...inRegion,
        InstanceId: "r-2",
        InstanceClass: "redis.shard.small.ce",
        ShardCount: 4,
        ForceUpgrade: true,
        EffectiveTime: "Immediately",
        ClientToken: "{uuid}",
      }),
      rpc("DescribeSecurityIps", { InstanceId: "r-2" }),
      rpc("DescribeInstanceSSL", { InstanceId: "r-2" }),
      rpc("DeleteInstance", { InstanceId: "r-2" }),
    ],
  },
  "Aliyun.DNS.Domain": {
    create: { domainName: "Audit.example." },
    update: {},
    bodies: true,
    sends: [
      rpc("AddDomain", { DomainName: "audit.example" }),
      rpc("DescribeDomainInfo", { DomainName: "audit.example" }),
      rpc("DescribeDomainRecords", { DomainName: "audit.example", PageNumber: 1, PageSize: 1 }),
      rpc("DeleteDomain", { DomainName: "audit.example" }),
    ],
  },
  "Aliyun.DNS.Domain with its records": {
    create: { domainName: "full.example", forceDestroy: true },
    update: {},
    bodies: true,
    sends: [
      rpc("AddDomain", { DomainName: "full.example" }),
      rpc("DescribeDomainInfo", { DomainName: "full.example" }),
      rpc("DeleteDomain", { DomainName: "full.example" }),
    ],
  },
  "Aliyun.DNS.Record": {
    // The longest of the account's domains that the name is in.
    create: { name: "www.example.app", type: "A", value: "192.0.2.1" },
    update: { value: "192.0.2.2", ttl: 1200, line: "telecom" },
    bodies: true,
    sends: [
      rpc("DescribeDomains", { PageNumber: 1, PageSize: 100 }),
      rpc("AddDomainRecord", {
        DomainName: "example.app",
        RR: "www",
        Type: "A",
        Value: "192.0.2.1",
        TTL: 600,
        Line: "default",
      }),
      rpc("DescribeDomainRecordInfo", { RecordId: "1" }),
      rpc("UpdateDomainRecord", {
        RecordId: "1",
        RR: "www",
        Type: "A",
        Value: "192.0.2.2",
        TTL: 1200,
        Line: "telecom",
      }),
      rpc("DeleteDomainRecord", { RecordId: "1" }),
    ],
  },
  "Aliyun.DNS.RecordSet": {
    create: {
      zone: "example.app",
      records: [{ name: "example.app", type: "MX", value: "mail.example.app", priority: 5 }],
    },
    update: { records: [{ name: "a.example.app", type: "TXT", value: "a+b", ttl: 60 }] },
    bodies: true,
    sends: [
      rpc("AddDomainRecord", {
        DomainName: "example.app",
        RR: "@",
        Type: "MX",
        Value: "mail.example.app",
        TTL: 600,
        Line: "default",
        Priority: 5,
      }),
      rpc("AddDomainRecord", {
        DomainName: "example.app",
        RR: "a",
        Type: "TXT",
        Value: "a+b",
        TTL: 60,
        Line: "default",
      }),
      rpc("DescribeDomainRecordInfo", { RecordId: "2" }),
      rpc("DescribeDomainRecordInfo", { RecordId: "3" }),
      rpc("DeleteDomainRecord", { RecordId: "2" }),
      rpc("DeleteDomainRecord", { RecordId: "3" }),
    ],
  },
};
/** What a stack loads its secrets with. It finds the secret that is there from the start. */
export const SECRETS = {
  "Aliyun.Secrets": {
    options: { prefix: "audit-" },
    bodies: true,
    sends: [
      rpc("ListSecrets", { PageNumber: 1, PageSize: 100 }),
      rpc("GetSecretValue", { SecretName: "audit-secret" }),
    ],
  },
};

const bucket = { bucketName: BUCKET };
const object = { key: "a folder/one+two.txt" };
/** The same object as OSS wants it in a path. It is there before the first scenario. */
export const OBJECT_PATH = "/a%20folder/one%2Btwo.txt";
const versionId = "CAEQ/1+2=";
const VERSION = "versionId=CAEQ%2F1%2B2%3D";
const settings = {
  contentType: "text/plain",
  cacheControl: "no-cache",
  contentDisposition: "inline",
  contentEncoding: "gzip",
  metadata: { By: "audit" },
};
const SETTINGS = {
  "content-type": "text/plain",
  "cache-control": "no-cache",
  "content-disposition": "inline",
  "content-encoding": "gzip",
  "x-oss-meta-by": "audit",
};
const key = { keyId: KEY };
const secret = { secretName: "audit-secret" };
const queue = { queueName: "audit-queue" };
const topic = { topicName: "audit-topic" };
const logstore = { projectName: "audit-project", logstoreName: "audit-store" };
const instance = { instanceId: "cri-audit" };
const domain = { domainName: "example.app" };
/** The private endpoint of the region. */
const INTERNAL = `${ACCOUNT}.mns.{region}-internal.aliyuncs.com`;
const FORM = { "content-type": "application/x-www-form-urlencoded" };
const XML = { "content-type": "text/xml" };
/** @param {string} action @param {Parameters<typeof form>[0]} parameters */
const rpcCall = (action, parameters) => ({
  sends: `${action} POST /?Format=JSON`,
  headers: FORM,
  body: form(parameters),
});
/** Data the way the fake KMS closes it. */
const CLOSED = Buffer.from(JSON.stringify([KEY, '{"for":"audit"}', "dGV4dA=="])).toString("base64");
/**
 * Two logs as the `LogGroup` of the documentation, byte by byte: a field starts with its
 * number times eight, plus two for one with a length, and its length.
 */
const LOG_GROUP = Buffer.concat([
  // Logs = 1, 20 bytes: Time = 1 with 1700000000 in groups of seven bits, Contents = 2.
  Buffer.from([0x0a, 20, 0x08, 0x80, 0xe2, 0xcf, 0xaa, 0x06, 0x12, 12, 0x0a, 5]),
  Buffer.from("level"),
  Buffer.from([0x12, 3]),
  Buffer.from("bad"),
  // The second log has text of more than one byte per character.
  Buffer.from([0x0a, 16, 0x08, 0x81, 0xe2, 0xcf, 0xaa, 0x06, 0x12, 8, 0x0a, 1]),
  Buffer.from("k"),
  Buffer.from([0x12, 3, 0xe6, 0x97, 0xa5]),
  // Topic = 3, Source = 4, LogTags = 6.
  Buffer.from([0x1a, 1]),
  Buffer.from("T"),
  Buffer.from([0x22, 1]),
  Buffer.from("S"),
  Buffer.from([0x32, 6, 0x0a, 1]),
  Buffer.from("x"),
  Buffer.from([0x12, 1]),
  Buffer.from("y"),
]);
const DELETE_BODY =
  "<Delete><Quiet>false</Quiet><Object><Key>one</Key></Object><Object><Key>two</Key></Object></Delete>";

/**
 * Every binding, by its ID and what is special about the scenario: what it is
 * bound to, the request to make, and the one request that has to come of it. The
 * headers and the body are complete, but for the headers that sign a request.
 * A binding that returns a signed URL sends nothing. Its URL counts as sent with
 * the expected method, which the signature has to cover.
 * In a body with `random`, `{uuid}` stands for a random ID. A body that is `packed` is
 * compressed on the wire, and there is more than one way to do that.
 * @type {Record<string, {
 *   to: object[], request?: unknown, sends: string, bucket?: string,
 *   headers?: Record<string, string>, body?: string | Uint8Array, random?: true, packed?: true,
 *   presigned?: true,
 * }>}
 */
export const CALLS = {
  "Aliyun.OSS.GetObject": {
    to: [bucket],
    request: { ...object, range: "bytes=0-1" },
    sends: `GetObject GET ${OBJECT_PATH}`,
    headers: { range: "bytes=0-1" },
  },
  "Aliyun.OSS.GetObject of a version": {
    to: [bucket],
    request: { ...object, versionId },
    sends: `GetObject GET ${OBJECT_PATH}?${VERSION}`,
  },
  "Aliyun.OSS.HeadObject": {
    to: [bucket],
    request: object,
    sends: `HeadObject HEAD ${OBJECT_PATH}`,
  },
  "Aliyun.OSS.HeadObject of a version": {
    to: [bucket],
    request: { ...object, versionId },
    sends: `HeadObject HEAD ${OBJECT_PATH}?${VERSION}`,
  },
  "Aliyun.OSS.PutObject": {
    to: [bucket],
    request: { ...object, body: "text" },
    sends: `PutObject PUT ${OBJECT_PATH}`,
    headers: { "content-type": "application/octet-stream", "content-md5": md5("text") },
    body: "text",
  },
  "Aliyun.OSS.PutObject with every setting": {
    to: [bucket],
    request: { ...object, ...settings, body: "text", forbidOverwrite: true },
    sends: `PutObject PUT ${OBJECT_PATH}`,
    headers: { ...SETTINGS, "content-md5": md5("text"), "x-oss-forbid-overwrite": "true" },
    body: "text",
  },
  "Aliyun.OSS.DeleteObject": {
    to: [bucket],
    request: object,
    sends: `DeleteObject DELETE ${OBJECT_PATH}`,
  },
  "Aliyun.OSS.DeleteObject of a version": {
    to: [bucket],
    request: { ...object, versionId },
    sends: `DeleteObject DELETE ${OBJECT_PATH}?${VERSION}`,
  },
  "Aliyun.OSS.DeleteObjects": {
    to: [bucket],
    request: { keys: ["one", "two"] },
    sends: "DeleteMultipleObjects POST /?delete",
    headers: { "content-type": "application/xml", "content-md5": md5(DELETE_BODY) },
    body: DELETE_BODY,
  },
  "Aliyun.OSS.ListObjectsV2": {
    to: [bucket],
    request: {},
    sends: "ListObjectsV2 GET /?encoding-type=url&list-type=2",
  },
  "Aliyun.OSS.ListObjectsV2 with every parameter": {
    to: [bucket],
    request: {
      prefix: "a folder/",
      delimiter: "/",
      maxKeys: 5,
      startAfter: "a folder/b",
      continuationToken: "next+page=",
    },
    sends:
      "ListObjectsV2 GET /?continuation-token=next%2Bpage%3D&delimiter=%2F&encoding-type=url&list-type=2&max-keys=5&prefix=a%20folder%2F&start-after=a%20folder%2Fb",
  },
  "Aliyun.OSS.CopyObject": {
    to: [bucket, { bucketName: "audit-copy" }],
    request: { key: "copy.txt", sourceKey: object.key },
    bucket: "audit-copy",
    sends: "CopyObject PUT /copy.txt",
    headers: { "x-oss-copy-source": `/${BUCKET}${OBJECT_PATH}` },
  },
  "Aliyun.OSS.CopyObject of a version with new settings": {
    to: [bucket, { bucketName: "audit-copy" }],
    request: {
      key: "copy.txt",
      sourceKey: object.key,
      sourceVersionId: versionId,
      replaceSettings: settings,
      forbidOverwrite: true,
    },
    bucket: "audit-copy",
    sends: "CopyObject PUT /copy.txt",
    headers: {
      ...SETTINGS,
      "x-oss-copy-source": `/${BUCKET}${OBJECT_PATH}?${VERSION}`,
      "x-oss-metadata-directive": "REPLACE",
      "x-oss-forbid-overwrite": "true",
    },
  },
  "Aliyun.OSS.PresignGetObject": {
    to: [bucket],
    request: { ...object, expiresIn: 60 },
    presigned: true,
    sends: `GetObject GET ${OBJECT_PATH}?x-oss-expires=60`,
  },
  "Aliyun.OSS.PresignGetObject of a version": {
    to: [bucket],
    request: {
      ...object,
      versionId,
      expiresIn: 60,
      responseContentType: "text/plain",
      responseContentDisposition: "inline",
    },
    presigned: true,
    sends: `GetObject GET ${OBJECT_PATH}?response-content-disposition=inline&response-content-type=text%2Fplain&${VERSION}&x-oss-expires=60`,
  },
  "Aliyun.OSS.PresignPutObject": {
    to: [bucket],
    request: { ...object, expiresIn: 60, contentType: "text/plain" },
    presigned: true,
    sends: `PutObject PUT ${OBJECT_PATH}?x-oss-expires=60`,
    headers: { "content-type": "text/plain" },
  },
  "Aliyun.FC.InvokeFunction": {
    to: [inFunction],
    request: {},
    sends: `InvokeFunction POST ${FUNCTION}/invocations`,
    headers: { "content-type": "application/octet-stream", "x-fc-invocation-type": "Sync" },
  },
  "Aliyun.KMS.Encrypt": {
    to: [key],
    request: { plaintext: "text" },
    ...rpcCall("Encrypt", { KeyId: KEY, Plaintext: "dGV4dA==" }),
  },
  "Aliyun.KMS.Encrypt of bytes with a context": {
    to: [key],
    request: { plaintext: Uint8Array.of(0, 255), encryptionContext: { for: "audit" } },
    ...rpcCall("Encrypt", {
      KeyId: KEY,
      Plaintext: "AP8=",
      EncryptionContext: '{"for":"audit"}',
    }),
  },
  "Aliyun.KMS.Decrypt": {
    to: [key],
    request: { ciphertextBlob: CLOSED, encryptionContext: { for: "audit" } },
    ...rpcCall("Decrypt", { CiphertextBlob: CLOSED, EncryptionContext: '{"for":"audit"}' }),
  },
  "Aliyun.KMS.GenerateDataKey": {
    to: [key],
    ...rpcCall("GenerateDataKey", { KeyId: KEY, KeySpec: "AES_256" }),
  },
  "Aliyun.KMS.GenerateDataKey with every parameter": {
    to: [key],
    request: { keySpec: "AES_128", encryptionContext: { for: "audit" } },
    ...rpcCall("GenerateDataKey", {
      KeyId: KEY,
      KeySpec: "AES_128",
      EncryptionContext: '{"for":"audit"}',
    }),
  },
  "Aliyun.KMS.GetSecretValue": {
    to: [secret],
    ...rpcCall("GetSecretValue", { SecretName: "audit-secret" }),
  },
  "Aliyun.KMS.GetSecretValue of a version": {
    to: [secret],
    request: { versionId: "1", versionStage: "ACSCurrent" },
    ...rpcCall("GetSecretValue", {
      SecretName: "audit-secret",
      VersionId: "1",
      VersionStage: "ACSCurrent",
    }),
  },
  "Aliyun.KMS.PutSecretValue": {
    to: [secret],
    request: { secretData: "new" },
    random: true,
    ...rpcCall("PutSecretValue", {
      SecretName: "audit-secret",
      VersionId: "{uuid}",
      SecretData: "new",
      SecretDataType: "text",
    }),
  },
  "Aliyun.KMS.PutSecretValue with every parameter": {
    to: [secret],
    request: { secretData: Redacted.make("dGV4dA=="), secretDataType: "binary", versionId: "2" },
    ...rpcCall("PutSecretValue", {
      SecretName: "audit-secret",
      VersionId: "2",
      SecretData: "dGV4dA==",
      SecretDataType: "binary",
    }),
  },
  "Aliyun.MNS.SendMessage": {
    to: [queue],
    request: { body: 'a <b> & "c"\r\n' },
    sends: `SendMessage POST ${QUEUES}/audit-queue/messages`,
    headers: XML,
    body: mnsXml("Message", "<MessageBody>a &lt;b&gt; &amp; &quot;c&quot;&#13;\n</MessageBody>"),
  },
  "Aliyun.MNS.SendMessage from a VPC": {
    to: [queue, { internal: true }],
    request: { body: "text", delaySeconds: 5 },
    sends: `SendMessage POST ${INTERNAL}/queues/audit-queue/messages`,
    headers: XML,
    body: mnsXml("Message", "<MessageBody>text</MessageBody><DelaySeconds>5</DelaySeconds>"),
  },
  "Aliyun.MNS.BatchSendMessage": {
    to: [queue],
    request: [{ body: "one" }, { body: "two", delaySeconds: 5 }],
    sends: `BatchSendMessage POST ${QUEUES}/audit-queue/messages`,
    headers: XML,
    body: mnsXml(
      "Messages",
      "<Message><MessageBody>one</MessageBody></Message><Message><MessageBody>two</MessageBody><DelaySeconds>5</DelaySeconds></Message>",
    ),
  },
  "Aliyun.MNS.BatchSendMessage from a VPC": {
    to: [queue, { internal: true }],
    request: [{ body: "one" }],
    sends: `BatchSendMessage POST ${INTERNAL}/queues/audit-queue/messages`,
    headers: XML,
    body: mnsXml("Messages", "<Message><MessageBody>one</MessageBody></Message>"),
  },
  "Aliyun.MNS.ReceiveMessage": {
    to: [queue],
    sends: `ReceiveMessage GET ${QUEUES}/audit-queue/messages`,
  },
  "Aliyun.MNS.ReceiveMessage of several from a VPC": {
    to: [queue, { internal: true }],
    request: { maxMessages: 16, waitSeconds: 10 },
    sends: `BatchReceiveMessage GET ${INTERNAL}/queues/audit-queue/messages?numOfMessages=16&waitseconds=10`,
  },
  "Aliyun.MNS.DeleteMessage": {
    to: [queue],
    request: { receiptHandle: RECEIPT },
    // Message Service wants the receipt as it is.
    sends: `DeleteMessage DELETE ${QUEUES}/audit-queue/messages?ReceiptHandle=${RECEIPT}`,
  },
  "Aliyun.MNS.DeleteMessage from a VPC": {
    to: [queue, { internal: true }],
    request: { receiptHandle: RECEIPT },
    sends: `DeleteMessage DELETE ${INTERNAL}/queues/audit-queue/messages?ReceiptHandle=${RECEIPT}`,
  },
  "Aliyun.MNS.PublishMessage": {
    to: [topic],
    request: { body: "text" },
    sends: `PublishMessage POST ${TOPICS}/audit-topic/messages`,
    headers: XML,
    body: mnsXml("Message", "<MessageBody>text</MessageBody>"),
  },
  "Aliyun.MNS.PublishMessage from a VPC": {
    to: [topic, { internal: true }],
    request: { body: "text", messageTag: "created" },
    sends: `PublishMessage POST ${INTERNAL}/topics/audit-topic/messages`,
    headers: XML,
    body: mnsXml("Message", "<MessageBody>text</MessageBody><MessageTag>created</MessageTag>"),
  },
  "Aliyun.SLS.PutLogs": {
    to: [logstore],
    request: {
      logs: [
        { time: new Date(1_700_000_000_999), contents: { level: "bad" } },
        { time: new Date(1_700_000_001_000), contents: { k: "日" } },
      ],
      topic: "T",
      source: "S",
      tags: { x: "y" },
    },
    sends: `PutLogs POST audit-project.${LOGS}/logstores/audit-store/shards/lb`,
    headers: { "content-type": "application/x-protobuf", "x-log-compresstype": "lz4" },
    body: LOG_GROUP,
    packed: true,
  },
  "Aliyun.SLS.GetLogs": {
    to: [logstore],
    request: { from: new Date(1_700_000_000_000), to: new Date(1_700_000_060_000) },
    sends: `GetLogsV2 POST audit-project.${LOGS}/logstores/audit-store/logs`,
    headers: { "content-type": "application/json" },
    body: '{"from":1700000000,"to":1700000060,"query":"","topic":"","line":100,"offset":0,"reverse":false}',
  },
  "Aliyun.SLS.GetLogs with every parameter": {
    to: [logstore],
    request: {
      from: new Date(1_700_000_000_000),
      to: new Date(1_700_000_060_000),
      query: "level: bad",
      topic: "T",
      line: 5,
      offset: 10,
      reverse: true,
    },
    sends: `GetLogsV2 POST audit-project.${LOGS}/logstores/audit-store/logs`,
    headers: { "content-type": "application/json" },
    body: '{"from":1700000000,"to":1700000060,"query":"level: bad","topic":"T","line":5,"offset":10,"reverse":true}',
  },
  "Aliyun.CR.GetAuthorizationToken": {
    to: [instance],
    ...rpcCall("GetAuthorizationToken", { InstanceId: "cri-audit", ExpiresInHours: 1 }),
  },
  "Aliyun.CR.GetAuthorizationToken for a day": {
    to: [instance],
    request: { expiresInHours: 24 },
    ...rpcCall("GetAuthorizationToken", { InstanceId: "cri-audit", ExpiresInHours: 24 }),
  },
  "Aliyun.DNS.DescribeDomainRecords": {
    to: [domain],
    // Every record of the domain.
    ...rpcCall("DescribeDomainRecords", {
      DomainName: "example.app",
      SearchMode: "COMBINATION",
      PageNumber: 1,
      PageSize: 100,
    }),
  },
  "Aliyun.DNS.DescribeDomainRecords with every parameter": {
    to: [{ ...domain, arn: `acs:alidns::${ACCOUNT}:domain/example.app` }],
    request: {
      rr: "www",
      type: "A",
      value: "192.0.2.1",
      line: "telecom",
      status: "Enable",
      pageNumber: 2,
      pageSize: 500,
    },
    ...rpcCall("DescribeDomainRecords", {
      DomainName: "example.app",
      SearchMode: "COMBINATION",
      RRKeyWord: "www",
      Type: "A",
      ValueKeyWord: "192.0.2.1",
      Line: "telecom",
      Status: "Enable",
      PageNumber: 2,
      PageSize: 500,
    }),
  },
  "Aliyun.DNS.AddDomainRecord": {
    to: [domain],
    request: { rr: "_acme-challenge", type: "TXT", value: "a+b=" },
    ...rpcCall("AddDomainRecord", {
      DomainName: "example.app",
      RR: "_acme-challenge",
      Type: "TXT",
      Value: "a+b=",
      TTL: 600,
      Line: "default",
    }),
  },
  "Aliyun.DNS.AddDomainRecord with every parameter": {
    to: [{ ...domain, arn: `acs:alidns::${ACCOUNT}:domain/example.app` }],
    request: {
      rr: "@",
      type: "MX",
      value: "mx.example.app",
      ttl: 60,
      priority: 5,
      line: "telecom",
    },
    ...rpcCall("AddDomainRecord", {
      DomainName: "example.app",
      RR: "@",
      Type: "MX",
      Value: "mx.example.app",
      TTL: 60,
      Priority: 5,
      Line: "telecom",
    }),
  },
  "Aliyun.FC.InvokeFunction for later": {
    to: [inFunction],
    request: { payload: "{}", contentType: "application/json", invocationType: "Async" },
    sends: `InvokeFunction POST ${FUNCTION}/invocations`,
    headers: { "content-type": "application/json", "x-fc-invocation-type": "Async" },
    body: "{}",
  },
};
/** The resource or binding a scenario is about. @param {string} from */
export const idOf = (from) => from.split(" ")[0];
