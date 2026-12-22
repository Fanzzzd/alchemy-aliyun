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
// the region of the caller.
import { createHash } from "node:crypto";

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

const inFunction = { functionName: "audit" };
const FUNCTION = "/2023-03-30/functions/audit";
/**
 * Every resource: the properties to create it with and what an update changes.
 * With a read and a delete they send each operation of the resource, and those
 * are the ones in `sends`, in any order and number.
 * @type {Record<string, { create: object, update: object, sends: string[] }>}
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
const DELETE_BODY =
  "<Delete><Quiet>false</Quiet><Object><Key>one</Key></Object><Object><Key>two</Key></Object></Delete>";

/**
 * Every binding, by its ID and what is special about the scenario: what it is
 * bound to, the request to make, and the one request that has to come of it. The
 * headers and the body are complete, but for the headers that sign a request.
 * A binding that returns a signed URL sends nothing. Its URL counts as sent with
 * the expected method, which the signature has to cover.
 * @type {Record<string, {
 *   to: object[], request: Record<string, unknown>, sends: string,
 *   bucket?: string, headers?: Record<string, string>, body?: string, presigned?: true,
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
  "Aliyun.FC.InvokeFunction for later": {
    to: [inFunction],
    request: { payload: "{}", contentType: "application/json", invocationType: "Async" },
    sends: `InvokeFunction POST ${FUNCTION}/invocations`,
    headers: { "content-type": "application/json", "x-fc-invocation-type": "Async" },
    body: "{}",
  },
};
/** The binding a scenario in {@link CALLS} is about. @param {string} from */
export const bindingOf = (from) => from.split(" ")[0];
