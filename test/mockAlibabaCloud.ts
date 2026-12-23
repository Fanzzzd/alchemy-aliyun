import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { Redacted } from "effect";
import { z } from "zod";
import {
  hostsOf,
  mnsOperation,
  operationOf,
  ossOperation,
  parameterProblems,
  projectOf,
  protocolProblems,
  slsOperation,
} from "../scripts/lib/official.mjs";
import { emulateServices } from "../scripts/lib/services.mjs";
import { verifyAcs3, verifyMns, verifyOss4, verifySls } from "../scripts/lib/wire.mjs";
import { element as el, parseXml, many } from "../src/Protocol/xml.ts";
import { ACCOUNT, mockRam, type Identity } from "./mockRam.ts";

const scaling = z.strictObject({
  MinCapacity: z.number(),
  MaxCapacity: z.number(),
  AutoPause: z.boolean(),
  SwitchForce: z.boolean(),
});
const labels = z.array(z.strictObject({ Key: z.string(), Value: z.string() }));
const tagRequest = z.strictObject({
  ResourceType: z.literal("FUNCTION"),
  ResourceId: z.tuple([z.string()]),
  Tag: labels,
});
/** The configuration of a trigger for the events of a bucket, with nothing left out. */
const eventSource = z.strictObject({
  events: z.array(z.string().regex(/^oss:Object\w+:(?:\w+|\*)$/)).min(1),
  filter: z.strictObject({ key: z.strictObject({ prefix: z.string(), suffix: z.string() }) }),
});
const endpoint = "123456.cn-hongkong.fc.aliyuncs.com";
const REGION = "cn-hongkong";
const json = z.record(z.string(), z.unknown());
type Row = z.infer<typeof json>;
type Form = Record<string, string>;
type StoredObject = { bytes: Buffer; headers: Record<string, string> };
/** A version without an object is a delete marker. */
type Version = { id: string; object?: StoredObject };
type Bucket = {
  config: Map<string, string>;
  /** Object bodies as text. Tests may read and change them. */
  objects: Map<string, string>;
  /** The exact bytes and settings of objects that were uploaded. */
  stored: Map<string, StoredObject>;
  /** Every version of a key, oldest first, from the time the bucket keeps versions. */
  versions: Map<string, Version[]>;
  versioning?: string;
  /** @default "oss-cn-hongkong" */
  location?: string;
  acl: string;
  storage: string;
  redundancy: string;
};
const version = (s: string | Buffer) => '"' + createHash("md5").update(s).digest("hex") + '"';
const futureSslExpiry = () =>
  new Date(Date.now() + 365 * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");
const LAST_MODIFIED = "2026-01-02T03:04:05.000Z";
const storedHeader =
  /^(x-oss-meta-.+|content-type|cache-control|content-disposition|content-encoding)$/;
function fail(
  res: ServerResponse,
  status: number,
  Code: string,
  Message = "simulated failure",
  AccessDeniedDetail?: Record<string, string>,
) {
  if (res.req.method === "HEAD")
    res.setHeader(
      "x-oss-err",
      Buffer.from(`<Error><Code>${Code}</Code><RequestId>mock</RequestId></Error>`).toString(
        "base64",
      ),
    );
  res.writeHead(status);
  res.end(JSON.stringify({ Code, RequestId: "mock", Message, AccessDeniedDetail }));
}
/** A request as it arrived, and the host it was meant for. */
type Wire = Parameters<typeof verifyMns>[0];
/** What a running function gets: its event and the account's permissions of its role. */
type Handler = (event: Buffer) => { body: string; errorType?: string };
/** An answer to give instead of the real one. */
export interface Refusal {
  status: number;
  code: string;
  message?: string;
  detail?: Record<string, string>;
  /** The request takes effect all the same, as when a gateway gives up on the answer. */
  applied?: true;
}

export async function mockAlibabaCloud() {
  const actions: string[] = [];
  /** The hosts of the requests to Message Service and Log Service. */
  const hosts: string[] = [];
  const buckets = new Map<string, Bucket>();
  const fc = new Map<string, Row>(),
    db = new Map<string, Form>();
  const tokens = new Map<string, string>();
  const faults = new Map<
    string,
    // `undefined` lets one call through.
    (number | Refusal | "disconnect" | "garbled" | "stall" | "lostRelease" | undefined)[]
  >();
  const stalled = Promise.withResolvers<void>();
  const objectActions: string[] = [];
  const pending = new Map<string, Form>();
  const specChanges: Form[] = [];
  const sslResponses: Array<{
    SSLEnabled?: string | null;
    ConnectionString?: string | null;
    CAType?: string | null;
    LastModifyStatus?: string | null;
  }> = [];
  const proxyStatusResponses: Array<{
    DBProxyInstanceStatus?: string | null;
    DBProxyConnectStringItems?: {
      DBProxyConnectStringItems?: Array<{
        DBProxyConnectString?: string | null;
        DBProxyEndpointName?: string | null;
      }>;
    };
  }> = [];
  const proxySslResponses: Array<{
    DbProxyCertListItems?: {
      DbProxyCertListItems?: Array<{
        EndpointName?: string | null;
        CertCommonName?: string | null;
        SslExpiredTime?: string | null;
      }>;
    };
  }> = [];
  const proxySslChanges: Form[] = [];
  const tagCalls: Row[] = [];
  let serial = 0;
  const id = () => String(++serial);
  const root: Identity = {
    kind: "account",
    name: "root",
    accessKeyId: "test",
    secret: randomUUID(),
  };
  const ram = mockRam(root, id);
  /** Every service but Object Storage Service, Function Compute, RAM and RDS. */
  const services = emulateServices({ region: REGION, account: ACCOUNT });
  const { net, dns }: Record<"net" | "dns", Map<string, Form>> = services;
  const rules: Map<string, Form[]> = services.rules;
  const settings = {
    ignoreConditions: false,
    vpcRegion: "cn-hongkong",
    emptyTagRoot: false,
    omitScaling: false,
    omitPrivileges: false,
    omitStorageType: false,
    lagSpec: false,
    /** Emulate RDS PostgreSQL Serverless's built-in database proxy endpoint (.rwlb.) and DB-level grants. */
    rdsProxyEndpoint: false,
    rdsPgDatabaseGrants: false,
    /** Emulate FC 3.0 GetFunction returning null state and lastUpdateStatus on custom runtimes. */
    nullFunctionState: false,
    /** One-shot role override(s) returned by GetFunction before returning the updated role. */
    lagFunctionRoles: [] as string[],
    /** Hold RAM users and role sessions to their policies. The account's own key may do anything. */
    enforceRam: true,
  };
  /** Every permission check of a caller that is not the account itself. */
  const decisions: { caller: string; action: string; resource: string; allowed: boolean }[] = [];
  const handlers = new Map<string, Handler>();
  const invocations: { functionName: string; type: string; contentType: string }[] = [];
  const allowed = (identity: Identity, action: string, resource: string) => {
    if (identity.kind === "account" || !settings.enforceRam) return true;
    const ok = ram.allows(identity, action, resource);
    decisions.push({ caller: identity.name, action, resource, allowed: ok });
    return ok;
  };
  const objectOf = (b: Bucket, key: string): StoredObject | undefined => {
    const text = b.objects.get(key);
    if (text === undefined) return;
    const stored = b.stored.get(key);
    return stored?.bytes.toString("utf8") === text
      ? stored
      : { bytes: Buffer.from(text), headers: {} };
  };
  const put = (b: Bucket, key: string, object: StoredObject | undefined) => {
    if (object) {
      b.objects.set(key, object.bytes.toString("utf8"));
      b.stored.set(key, object);
    } else {
      b.objects.delete(key);
      b.stored.delete(key);
    }
  };
  /** Change the current object. A bucket that keeps versions answers with the ID of the new one. */
  const store = (b: Bucket, key: string, object: StoredObject | undefined, res: ServerResponse) => {
    put(b, key, object);
    if (b.versioning !== "Enabled") return;
    const version = { id: "version-" + id(), object };
    b.versions.set(key, [...(b.versions.get(key) ?? []), version]);
    res.setHeader("x-oss-version-id", version.id);
    if (!object) res.setHeader("x-oss-delete-marker", "true");
  };
  const versionOf = (b: Bucket, key: string, versionId: string | undefined) =>
    versionId === undefined
      ? objectOf(b, key)
      : b.versions.get(key)?.find((v) => v.id === versionId)?.object;
  /** Delete the current object, or one version of it for good. */
  const remove = (b: Bucket, key: string, versionId: string | undefined, res: ServerResponse) => {
    if (versionId === undefined) return store(b, key, undefined, res);
    const rest = (b.versions.get(key) ?? []).filter((v) => v.id !== versionId);
    if (rest.length) b.versions.set(key, rest);
    else b.versions.delete(key);
    put(b, key, rest.at(-1)?.object);
  };
  function oss(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    bytes: Buffer,
    identity: Identity,
  ) {
    const body = bytes.toString("utf8");
    const [, bucket, ...rest] = decodeURIComponent(url.pathname).split("/");
    const key = rest.join("/"),
      query = url.searchParams,
      sub = [...query.keys()][0] ?? "";
    const b = buckets.get(bucket),
      method = req.method ?? "";
    const arn = (name: string, path = "") =>
      `acs:oss:oss-cn-hongkong:${ACCOUNT}:${name}${path && "/" + path}`;
    const deleted =
      !key && query.has("delete")
        ? z
            .object({
              Delete: z.object({
                Object: many(z.object({ Key: z.string(), VersionId: z.string().optional() })),
              }),
            })
            .parse(parseXml(body)).Delete.Object
        : [];
    const headers = req.headers;
    const request = ossOperation({ method, bucket, key, query, headers, deleted });
    const { versionId, copyFrom: source } = request;
    if (!request.needs.every((n) => allowed(identity, n.action, arn(n.bucket, n.key))))
      return fail(res, 403, "AccessDenied");
    if (!b) {
      if (method !== "PUT" || key || sub) return fail(res, 404, "NoSuchBucket");
      const data = z
        .object({
          CreateBucketConfiguration: z.object({
            StorageClass: z.string(),
            DataRedundancyType: z.string(),
          }),
        })
        .parse(parseXml(body)).CreateBucketConfiguration;
      buckets.set(bucket, {
        config: new Map(),
        objects: new Map(),
        stored: new Map(),
        versions: new Map(),
        acl: "private",
        storage: data.StorageClass,
        redundancy: data.DataRedundancyType,
      });
      return res.end();
    }
    if (key) {
      const op = (key.startsWith(".alchemy-mutex/") ? "mutex" : "object") + "." + method;
      objectActions.push(op);
      const fault = faults.get(op)?.shift();
      if (fault === "stall") {
        stalled.resolve();
        return;
      }
      if (fault === "lostRelease") {
        b.objects.set(key, "another writer");
        return fail(res, 503, "ServiceUnavailable");
      }
      if (typeof fault === "object")
        return fail(res, fault.status, fault.code, fault.message, fault.detail);
      if (typeof fault === "number") return fail(res, fault, "ServiceUnavailable");
      const present = b.objects.get(key);
      const match = req.headers["if-match"];
      if (
        !settings.ignoreConditions &&
        match &&
        (present === undefined || match !== version(present))
      )
        return fail(res, 412, "PreconditionFailed");
      if (method === "PUT") {
        if (
          !settings.ignoreConditions &&
          !b.versioning &&
          present !== undefined &&
          req.headers["x-oss-forbid-overwrite"] === "true"
        )
          return fail(res, 409, "FileAlreadyExists");
        const headers = Object.fromEntries(
          Object.entries(req.headers).flatMap(([name, value]) =>
            storedHeader.test(name) ? [[name, String(value)]] : [],
          ),
        );
        if (source) {
          const from = buckets.get(source.bucket);
          const original = from && versionOf(from, source.key, source.versionId);
          if (!original) return fail(res, 404, "NoSuchKey");
          const replace = req.headers["x-oss-metadata-directive"] === "REPLACE";
          const copy = { bytes: original.bytes, headers: replace ? headers : original.headers };
          store(b, key, copy, res);
          return res.end(
            "<CopyObjectResult>" +
              el("ETag", version(original.bytes)) +
              el("LastModified", LAST_MODIFIED) +
              "</CopyObjectResult>",
          );
        }
        store(b, key, { bytes, headers }, res);
        res.setHeader("ETag", version(bytes));
        return res.end();
      }
      if (method === "DELETE") {
        remove(b, key, versionId, res);
        return res.end();
      }
      const object = versionOf(b, key, versionId);
      // OSS may hide a missing key from a caller that may not list the bucket.
      if (!object)
        return allowed(identity, "oss:ListObjects", arn(bucket))
          ? fail(res, 404, versionId ? "NoSuchVersion" : "NoSuchKey")
          : fail(res, 403, "AccessDenied");
      const current = b.versions.get(key)?.at(-1)?.id;
      if (versionId ?? current) res.setHeader("x-oss-version-id", versionId ?? String(current));
      for (const [name, value] of Object.entries(object.headers)) res.setHeader(name, value);
      for (const name of ["content-type", "content-disposition", "cache-control"]) {
        const override = query.get("response-" + name);
        if (override !== null) res.setHeader(name, override);
      }
      res.setHeader("ETag", version(object.bytes));
      res.setHeader("Last-Modified", new Date(LAST_MODIFIED).toUTCString());
      const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? "");
      const content = range
        ? object.bytes.subarray(Number(range[1]), Number(range[2]) + 1)
        : object.bytes;
      res.setHeader("Content-Length", content.length);
      res.statusCode = range ? 206 : 200;
      return method === "HEAD" ? res.end() : res.end(content);
    }
    if (query.has("list-type")) {
      const prefix = query.get("prefix") ?? "",
        delimiter = query.get("delimiter"),
        size = Number(query.get("max-keys") ?? 3);
      const names = [...b.objects.keys()]
        .filter((k) => k.startsWith(prefix) && k > (query.get("start-after") ?? ""))
        .map((k) => {
          const end = delimiter ? k.indexOf(delimiter, prefix.length) : -1;
          return end < 0 ? k : k.slice(0, end + 1);
        });
      const keys = [...new Set(names)].toSorted();
      const start = Number(query.get("continuation-token") ?? 0),
        page = keys.slice(start, start + size),
        more = start + page.length < keys.length;
      const encoding = query.get("encoding-type");
      const text = (k: string) =>
        encoding === "url" ? new URLSearchParams({ k }).toString().slice(2) : k;
      return res.end(
        "<ListBucketResult>" +
          el("IsTruncated", more) +
          el("EncodingType", encoding ?? undefined) +
          (more ? el("NextContinuationToken", start + size) : "") +
          page
            .map((k) => {
              const object = objectOf(b, k);
              return object
                ? "<Contents>" +
                    el("Key", text(k)) +
                    el("ETag", version(object.bytes)) +
                    el("Size", object.bytes.length) +
                    el("LastModified", LAST_MODIFIED) +
                    el("StorageClass", "Standard") +
                    "</Contents>"
                : "<CommonPrefixes>" + el("Prefix", text(k)) + "</CommonPrefixes>";
            })
            .join("") +
          "</ListBucketResult>",
      );
    }
    if (sub === "delete") {
      const rows = deleted.map(({ Key, VersionId }) => {
        remove(b, Key, VersionId, res);
        return "<Deleted>" + el("Key", Key) + el("VersionId", VersionId) + "</Deleted>";
      });
      return res.end("<DeleteResult>" + rows.join("") + "</DeleteResult>");
    }
    if (method === "DELETE") {
      if (sub) b.config.delete(sub);
      else if (b.objects.size || b.versions.size) return fail(res, 409, "BucketNotEmpty");
      else buckets.delete(bucket);
      return res.end();
    }
    if (method === "PUT") {
      if (!sub) return fail(res, 409, "BucketAlreadyExists");
      if (sub === "acl") b.acl = String(req.headers["x-oss-acl"]);
      else if (sub === "policy") {
        const policy = json.parse(JSON.parse(body));
        if (policy.Version !== "1") return fail(res, 400, "MalformedPolicyDocument");
        b.config.set(sub, body);
      } else {
        parseXml(body);
        b.config.set(sub, body);
      }
      return res.end();
    }
    if (sub === "bucketInfo")
      return res.end(
        "<BucketInfo><Bucket>" +
          el("Location", b.location ?? "oss-cn-hongkong") +
          el("StorageClass", b.storage) +
          el("DataRedundancyType", b.redundancy) +
          "<AccessControlList>" +
          el("Grant", b.acl) +
          "</AccessControlList>" +
          el("Versioning", b.versioning) +
          "<ServerSideEncryptionRule><SSEAlgorithm>AES256</SSEAlgorithm></ServerSideEncryptionRule></Bucket></BucketInfo>",
      );
    if (sub === "tagging" && !b.config.has(sub))
      return res.end(
        settings.emptyTagRoot ? "<Tagging/>" : "<Tagging>\n  <TagSet>\n  </TagSet>\n</Tagging>",
      );
    if (!b.config.has(sub)) return fail(res, 404, "NoSuchConfiguration");
    return res.end(b.config.get(sub));
  }
  const functionOf = (path: string) => {
    const name = /^\/2023-03-30\/functions\/([^/]+)/.exec(path)?.[1];
    return name === undefined ? undefined : { name, row: fc.get("/2023-03-30/functions/" + name) };
  };
  /** Aliases, and the per-function settings that FC addresses by a fixed path. */
  function subResource(action: string, url: URL, p: Row, res: ServerResponse, method: string) {
    const target = functionOf(url.pathname);
    if (!target?.row) return fail(res, 404, "FunctionNotFound");
    const path = url.pathname.slice(("/2023-03-30/functions/" + target.name).length);
    const [verb, kind] = [/^(Get|Put|Create|Update|Delete)/.exec(action)?.[0], action];
    const verbs = { Get: "GET", Put: "PUT", Create: "POST", Update: "PUT", Delete: "DELETE" };
    const expected = kind.endsWith("Alias")
      ? verb === "Create"
        ? /^\/aliases$/
        : /^\/aliases\/[\w-]+$/
      : kind.endsWith("AsyncInvokeConfig")
        ? /^\/async-invoke-config$/
        : /^\/concurrency$/;
    if (!verb || verbs[verb as keyof typeof verbs] !== method || !expected.test(path))
      return fail(res, 400, "InvalidRoute");
    const key =
      url.pathname +
      (verb === "Create" ? "/" + p.aliasName : "") +
      (url.searchParams.size ? "?" + url.searchParams : "");
    const current = fc.get(key);
    if (verb === "Create" && current) return fail(res, 409, "AliasAlreadyExists");
    if (!["Create", "Put"].includes(verb) && !current) return fail(res, 404, "NotFound");
    if (verb === "Delete") {
      fc.delete(key);
      return res.writeHead(204).end();
    }
    if (verb !== "Get") fc.set(key, { ...(verb === "Update" ? current : {}), ...p });
    return res.end(JSON.stringify(fc.get(key)));
  }
  function invoke(req: IncomingMessage, url: URL, event: Buffer, res: ServerResponse) {
    const target = functionOf(url.pathname);
    if (!url.pathname.endsWith("/invocations") || !target) return fail(res, 400, "InvalidRoute");
    if (!target.row) return fail(res, 404, "FunctionNotFound");
    const type = String(req.headers["x-fc-invocation-type"]);
    invocations.push({
      functionName: target.name,
      type,
      contentType: String(req.headers["content-type"]),
    });
    res.setHeader("x-fc-request-id", "request-" + invocations.length);
    if (type === "Async") return res.writeHead(202).end();
    const result = handlers.get(target.name)?.(event) ?? { body: event };
    if ("errorType" in result && result.errorType)
      res.setHeader("x-fc-error-type", result.errorType);
    return res.end(result.body);
  }
  /**
   * The environment a function's code sees: its own variables, and the STS
   * credentials of its role when it has one that trusts Function Compute.
   */
  const functionEnvironment = (functionName: string): Record<string, string> => {
    const row = fc.get("/2023-03-30/functions/" + functionName);
    if (!row) throw Error("No such function: " + functionName);
    const environment: Record<string, string> = {
      ...z.record(z.string(), z.string()).parse(row.environmentVariables ?? {}),
      FC_FUNCTION_NAME: functionName,
      FC_REGION: "cn-hongkong",
      FC_ACCOUNT_ID: ACCOUNT,
      ALIBABA_CLOUD_ENDPOINT_OVERRIDE: credentials.endpointOverride,
    };
    if (!row.role) return environment;
    const role = ram.roleOf(String(row.role));
    if (!ram.trusts(role, "Service", "fc.aliyuncs.com"))
      throw Error("The role does not trust Function Compute: " + role);
    const session = ram.startSession(role);
    return {
      ...environment,
      ALIBABA_CLOUD_ACCESS_KEY_ID: session.accessKeyId,
      ALIBABA_CLOUD_ACCESS_KEY_SECRET: session.secret,
      ALIBABA_CLOUD_SECURITY_TOKEN: session.token,
    };
  };
  /** What Function Compute has against a trigger for the events of a bucket. */
  function eventSourceProblem(functionName: string, trigger: Row, action: string) {
    if (!fc.has("/2023-03-30/functions/" + functionName)) return "FunctionNotFound";
    const [, bucket] =
      /^acs:oss:cn-hongkong:123456:([a-z0-9-]+)$/.exec(String(trigger.sourceArn)) ?? [];
    if (!bucket || !buckets.has(bucket)) return "InvalidSourceArn";
    const role = ram.roleOf(String(trigger.invocationRole));
    // Function Compute checks at once whether the bucket can take on the role.
    if (!ram.roles.has(role) || !ram.trusts(role, "Service", "oss.aliyuncs.com"))
      return "InvalidInvocationRole";
    const config = eventSource.parse(JSON.parse(String(trigger.triggerConfig)));
    if (action !== "CreateTrigger") return;
    const { prefix, suffix } = config.filter.key;
    for (const other of fc.values()) {
      if (other.triggerType !== "oss" || other.sourceArn !== trigger.sourceArn) continue;
      const theirs = eventSource.parse(JSON.parse(String(other.triggerConfig)));
      const { prefix: start, suffix: end } = theirs.filter.key;
      const either = (a: string, b: string, part: "startsWith" | "endsWith") =>
        a[part](b) || b[part](a);
      if (
        theirs.events.some((event) => config.events.includes(event)) &&
        either(start, prefix, "startsWith") &&
        either(end, suffix, "endsWith")
      )
        return "OverlappingEventSource";
    }
  }
  function roa(action: string, url: URL, p: Row, res: ServerResponse, method: string) {
    const path = url.pathname;
    if (/(Alias|AsyncInvokeConfig|ConcurrencyConfig)$/.test(action))
      return subResource(action, url, p, res, method);
    const role = String(p.role ?? "");
    if (role.startsWith("acs:ram:") && !ram.roles.has(ram.roleOf(role)))
      return fail(res, 400, "InvalidRole");
    if (action === "TagResources" || action === "UntagResources") {
      if (path !== "/2023-03-30/tags-v2") return fail(res, 400, "InvalidTagPath");
      const query = Object.fromEntries(url.searchParams);
      const tagging = action === "TagResources";
      if (
        tagging
          ? method !== "POST" || url.search
          : method !== "DELETE" || Object.keys(p).length || Object.keys(query).length !== 3
      )
        return fail(res, 400, "InvalidTagRequest");
      const request = tagging
        ? tagRequest.parse(p)
        : {
            ResourceId: z.tuple([z.string()]).parse(JSON.parse(query.ResourceId)),
            TagKey: z.array(z.string()).parse(JSON.parse(query.TagKey)),
            ResourceType: z.literal("function").parse(query.ResourceType),
          };
      const arn = request.ResourceId[0];
      const name = /^acs:fc:cn-hongkong:123456:functions\/([\w-]+)$/.exec(arn)?.[1];
      const fn = name && fc.get("/2023-03-30/functions/" + name);
      if (!fn) return fail(res, 400, "InvalidResourceId");
      const tags = new Map(labels.parse(fn.tags).map((t) => [t.Key, t.Value]));
      if ("Tag" in request) for (const t of request.Tag) tags.set(t.Key, t.Value);
      else for (const tag of request.TagKey) tags.delete(tag);
      fn.tags = [...tags].map(([Key, Value]) => ({ Key, Value }));
      tagCalls.push(request);
      return res.end();
    }
    const kind = action.replace(/^(Get|Update|Create|Delete)/, "");
    const name =
      kind === "Function" ? p.functionName : kind === "Trigger" ? p.triggerName : p.domainName;
    const key = action.startsWith("Create") ? path + "/" + name : path;
    const current = fc.get(key);
    const expectedMethod = action.startsWith("Get")
      ? "GET"
      : action.startsWith("Create")
        ? "POST"
        : action.startsWith("Update")
          ? "PUT"
          : "DELETE";
    const base = "/2023-03-30/";
    const matches =
      kind === "Function"
        ? /^functions\/[^/]+$/
        : kind === "Trigger"
          ? /^functions\/[^/]+\/triggers\/[^/]+$/
          : /^custom-domains\/[^/]+$/;
    if (expectedMethod !== method || !key.startsWith(base) || !matches.test(key.slice(base.length)))
      return fail(res, 400, "InvalidRoute");
    if (action === "CreateFunction") labels.parse(p.tags);
    if (p.code)
      z.union([
        z.strictObject({ zipFile: z.string() }),
        z.strictObject({
          ossBucketName: z.string(),
          ossObjectName: z.string(),
          checksum: z
            .string()
            .regex(/^\d{1,20}$/)
            .optional(),
        }),
      ]).parse(p.code);
    if (
      action === "CreateCustomDomain" &&
      ![...dns.values()].some(
        (r) =>
          r.Type === "CNAME" && r.Value === endpoint && r.RR + "." + r.DomainName === p.domainName,
      )
    )
      return fail(res, 400, "CNameNotConfigured");
    const oss = p.triggerType === "oss" || current?.triggerType === "oss";
    if (kind === "Trigger" && oss && !/^(?:Get|Delete)/.test(action)) {
      const problem = eventSourceProblem(path.split("/")[3], { ...current, ...p }, action);
      if (problem) return fail(res, 400, problem);
    } else if (p.triggerConfig) {
      const config = json.parse(JSON.parse(String(p.triggerConfig)));
      if ("jwtConfig" in config) return fail(res, 400, "InvalidJwtConfig");
      if (config.authType === "jwt") json.parse(JSON.parse(z.string().parse(config.authConfig)));
    }

    if (action.startsWith("Create")) {
      if (current) return fail(res, 409, "AlreadyExists");
      fc.set(key, {
        ...p,
        functionId: id(),
        state: settings.nullFunctionState ? null : "Active",
        lastModifiedTime: "2026-01-02T03:04:05Z",
        codeChecksum: null,
        functionArn: null,
        lastUpdateStatus: settings.nullFunctionState ? null : "Successful",
        qualifier: p.qualifier ?? null,
        triggerId: id(),
        httpTrigger:
          p.triggerType === "http"
            ? {
                urlInternet: "https://test.invalid",
                urlIntranet: "https://internal.invalid",
              }
            : null,
      });
    } else if (!current) return fail(res, 404, kind + "NotFound");
    else if (action.startsWith("Delete")) {
      // Deleting a function takes its aliases and settings with it.
      for (const name of fc.keys())
        if (name === key || (kind === "Function" && name.startsWith(key + "/"))) fc.delete(name);
    } else if (action.startsWith("Update")) Object.assign(current, p);
    const out = fc.get(key) ?? {};
    if (action === "GetFunction" && settings.lagFunctionRoles.length) {
      return res.end(JSON.stringify({ ...out, role: settings.lagFunctionRoles.shift() }));
    }
    return res.end(JSON.stringify(out));
  }
  function rpc(action: string, p: Form, res: ServerResponse) {
    const ok = (data: unknown = {}) => res.end(JSON.stringify(data));
    if (action === "GetCallerIdentity") return ok({ AccountId: "123456" });
    if (action === "CreateDBInstance") {
      scaling.parse(JSON.parse(p.ServerlessConfig));
      const DBInstanceId = tokens.get(p.ClientToken) ?? "db-" + id();
      tokens.set(p.ClientToken, DBInstanceId);
      if (!db.has(DBInstanceId)) db.set(DBInstanceId, { ...p, DBInstanceId, SSLEnabled: "off" });
      return ok({ DBInstanceId });
    }
    const dbInstanceId = p.DBInstanceId ?? p.DbInstanceId;
    if (dbInstanceId) {
      const r = db.get(dbInstanceId);
      if (!r) return fail(res, 404, "InvalidDBInstanceId.NotFound");
      const rdsHost = settings.rdsProxyEndpoint
        ? `${r.DBInstanceId}.rwlb.cnhk.rds.aliyuncs.com`
        : `${r.DBInstanceId}.internal`;
      if (action === "CreateAccount") {
        if (r.AccountName === p.AccountName) return fail(res, 400, "AccountAlreadyExists");
        delete r.AccountPrivilege;
        Object.assign(r, p);
        return ok();
      }
      if (action === "GrantAccountPrivilege") {
        if (
          p.AccountName !== r.AccountName ||
          p.DBName !== r.DBName ||
          p.AccountPrivilege !== "DBOwner" ||
          p.AccountPassword !== undefined
        )
          return fail(res, 400, "InvalidDBNameOrAccountPrivilege");
        if (r.AccountPrivilege === "DBOwner") return fail(res, 400, "DuplicatePrivilege");
        r.AccountPrivilege = p.AccountPrivilege;
        return ok();
      }
      if (action === "DescribeAccounts")
        return ok({
          Accounts: {
            DBInstanceAccount: r.AccountName
              ? [
                  {
                    AccountName: r.AccountName,
                    AccountStatus: "Available",
                    DatabasePrivileges: settings.omitPrivileges
                      ? undefined
                      : {
                          DatabasePrivilege:
                            !settings.rdsPgDatabaseGrants && r.DBName && r.AccountPrivilege
                              ? [
                                  {
                                    DBName: r.DBName,
                                    AccountPrivilege: r.AccountPrivilege,
                                  },
                                ]
                              : [],
                        },
                  },
                ]
              : [],
          },
        });
      if (action === "DescribeDatabases")
        return ok({
          Databases: {
            Database: r.DBName
              ? [
                  {
                    DBName: r.DBName,
                    DBStatus: "Running",
                    ...(settings.rdsPgDatabaseGrants
                      ? {
                          Accounts: {
                            AccountPrivilegeInfo:
                              r.AccountName && r.AccountPrivilege
                                ? [
                                    {
                                      Account: r.AccountName,
                                      AccountPrivilege:
                                        r.AccountPrivilege === "DBOwner"
                                          ? "ALL"
                                          : r.AccountPrivilege,
                                    },
                                  ]
                                : [],
                          },
                        }
                      : {}),
                  },
                ]
              : [],
          },
        });
      if (action === "DescribeDBProxy") {
        if (!settings.rdsProxyEndpoint) return fail(res, 404, "Proxy.NotFound");
        return ok(
          proxyStatusResponses.shift() ?? {
            DBProxyServiceStatus: "Startup",
            DBProxyInstanceStatus: r.ProxyStatus ?? "Running",
            DBProxyConnectStringItems: {
              DBProxyConnectStringItems: [
                {
                  DBProxyConnectString: rdsHost,
                  DBProxyEndpointName: r.DBInstanceId,
                },
              ],
            },
          },
        );
      }
      if (action === "GetDbProxyInstanceSsl") {
        if (!settings.rdsProxyEndpoint || !p.DbInstanceId || !p.RegionId)
          return fail(res, 400, "InvalidProxySslRead");
        return ok(
          proxySslResponses.shift() ?? {
            DbProxyCertListItems: {
              DbProxyCertListItems:
                r.ProxySSLEnabled === "1"
                  ? [
                      {
                        EndpointName: r.DBInstanceId,
                        EndpointType: "Primary",
                        CertCommonName: r.ProxySSLHost ?? rdsHost,
                        SslExpiredTime: r.ProxySSLExpiredTime || futureSslExpiry(),
                      },
                    ]
                  : [],
            },
          },
        );
      }
      if (action === "ModifyDbProxyInstanceSsl") {
        if (
          !settings.rdsProxyEndpoint ||
          p.DbProxyEndpointId !== r.DBInstanceId ||
          p.DbProxyConnectString !== rdsHost ||
          !["0", "1", "2"].includes(p.DbProxySslEnabled) ||
          !p.RegionId
        )
          return fail(res, 400, "InvalidProxySSL");
        if (
          p.DbProxySslEnabled === "2" &&
          (r.ProxySSLEnabled !== "1" || (r.ProxySSLHost ?? rdsHost) !== p.DbProxyConnectString)
        )
          return fail(res, 400, "InvalidProxySSLRenew");
        proxySslChanges.push(p);
        r.ProxySSLEnabled = p.DbProxySslEnabled === "0" ? "0" : "1";
        r.ProxySSLHost = p.DbProxySslEnabled === "0" ? "" : p.DbProxyConnectString;
        r.ProxySSLExpiredTime = p.DbProxySslEnabled === "0" ? "" : futureSslExpiry();
        r.ProxyStatus = "Running";
        return ok();
      }
      if (action === "DescribeDBInstanceSSL")
        return ok(
          sslResponses.shift() ?? {
            SSLEnabled: settings.rdsProxyEndpoint ? "off" : r.SSLEnabled,
            CAType: settings.rdsProxyEndpoint ? "" : r.CAType,
            ConnectionString: settings.rdsProxyEndpoint ? "" : r.ConnectionString,
            LastModifyStatus: r.LastModifyStatus,
          },
        );
      if (action === "ModifyDBInstanceSSL") {
        if (settings.rdsProxyEndpoint) return fail(res, 404, "InvalidConnectionString.NotFound");
        if (
          p.ConnectionString !== rdsHost ||
          !["1", "0"].includes(p.SSLEnabled) ||
          (p.SSLEnabled === "1" && p.CAType !== "aliyun")
        )
          return fail(res, 400, "InvalidSSL");
        r.SSLEnabled = p.SSLEnabled === "1" ? "on" : "off";
        r.CAType = p.CAType ?? "";
        r.ConnectionString = p.ConnectionString;
        r.LastModifyStatus = "success";
        return ok();
      }
      if (action === "DescribeDBInstanceAttribute") {
        const snapshot = { ...r };
        const config = scaling.parse(JSON.parse(snapshot.ServerlessConfig));
        const next = pending.get(dbInstanceId);
        if (next) {
          Object.assign(r, next);
          pending.delete(dbInstanceId);
        }
        return ok({
          Items: {
            DBInstanceAttribute: [
              {
                DBInstanceStorage: snapshot.DBInstanceStorage,
                DBInstanceStorageType: settings.omitStorageType
                  ? undefined
                  : snapshot.DBInstanceStorageType,
                EngineVersion: snapshot.EngineVersion,
                VPCId: snapshot.VPCId,
                Category: snapshot.Category.replace(/^s/, "S"),
                DBInstanceStatus: "Running",
                ServerlessConfig: settings.omitScaling
                  ? undefined
                  : {
                      ScaleMin: String(config.MinCapacity),
                      ScaleMax: config.MaxCapacity,
                      AutoPause: config.AutoPause,
                      SwitchForce: config.SwitchForce,
                    },
                ConnectionString: rdsHost,
                ...(settings.rdsProxyEndpoint ? { ProxyType: 2 } : {}),
                Port: "5432",
                DeletionProtection: r.DeletionProtection === "true",
              },
            ],
          },
        });
      }
      if (action === "DeleteDBInstance") {
        if (r.DeletionProtection === "true") return fail(res, 403, "DeletionProtection");
        db.delete(p.DBInstanceId);
      } else if (action === "ModifyDBInstanceSpec") {
        if (p.DBInstanceStorage !== undefined && p.ServerlessConfiguration !== undefined)
          return fail(res, 400, "InvalidParameter.NotSupportModifyServerlessConfigAndDiskTogether");
        if (pending.has(p.DBInstanceId)) return fail(res, 409, "SpecChangeInProgress");
        const next: Form = {};
        if (p.DBInstanceStorage !== undefined) {
          if (Number(p.DBInstanceStorage) < Number(r.DBInstanceStorage))
            return fail(res, 400, "StorageShrink");
          if (p.Direction !== "Up") return fail(res, 400, "InvalidDirection");
          next.DBInstanceStorage = p.DBInstanceStorage;
        } else {
          if (p.Direction !== "Serverless" || p.DBInstanceClass !== r.DBInstanceClass)
            return fail(res, 400, "InvalidServerlessSpec");
          const target = scaling.parse(JSON.parse(p.ServerlessConfiguration));
          next.ServerlessConfig = p.ServerlessConfiguration;
          // Capacity can settle before the switch policy changes.
          if (settings.lagSpec) {
            const previous = scaling.parse(JSON.parse(r.ServerlessConfig));
            r.ServerlessConfig = JSON.stringify({
              ...target,
              SwitchForce: previous.SwitchForce,
            });
          }
        }
        specChanges.push(p);
        if (settings.lagSpec) pending.set(p.DBInstanceId, next);
        else Object.assign(r, next);
      } else Object.assign(r, p);
      return ok();
    }
    return fail(res, 400, "UnexpectedAction");
  }
  /** Send an answer the way its service writes it. */
  const give = (res: ServerResponse, answer: ReturnType<typeof services.mns>) => {
    res.writeHead(answer.status, answer.headers);
    res.end(answer.body ?? undefined);
  };
  /** Requests to Message Service and Log Service, which name no operation. */
  function rest(request: Wire, res: ServerResponse) {
    const isMns = request.headers["x-mns-version"] !== undefined;
    const service = isMns ? "mns" : "sls";
    const place = { region: REGION, account: ACCOUNT };
    const [problem] = protocolProblems(request, place);
    if (problem) return give(res, services.failure(service, 400, "InvalidProtocol: " + problem));
    const checked = (isMns ? verifyMns : verifySls)(request, ram.identify);
    if ("error" in checked) return give(res, services.failure(service, 403, checked.error));
    const project = projectOf(request.host, REGION);
    const { needs } = isMns ? mnsOperation(request) : slsOperation({ ...request, project });
    const permitted = needs.every(({ action, resource }) =>
      allowed(
        checked.signer,
        action,
        `acs:${isMns ? "mns" : "log"}:${REGION}:${ACCOUNT}:${resource}`,
      ),
    );
    if (!permitted)
      return give(res, services.failure(service, 403, isMns ? "AccessDenied" : "Unauthorized"));
    give(res, isMns ? services.mns(request) : services.sls(request));
  }
  const server = createServer(async (req, res) => {
    try {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      const url = new URL(req.url ?? "/", "http://localhost");
      const [path, search = ""] = (req.url ?? "/").split("?");
      const method = req.method ?? "";
      // Every request arrives at this server. Those whose host says more than the service name it.
      const host = String(req.headers["x-forwarded-host"] ?? "");
      const wire = { method, host, path, search, headers: req.headers, body: bytes };
      const named = req.headers["x-acs-action"];
      const isRest = !named && host !== "";
      if (isRest) hosts.push(host);
      const action = isRest ? operationOf(wire, REGION).operation : String(named ?? "OSS");
      actions.push(action);
      const fault = faults.get(action)?.shift();
      if (fault === "stall") {
        stalled.resolve();
        return;
      }
      if (fault === "disconnect") {
        req.socket.destroy();
        return;
      }
      // Each of these services has its own way to write a refusal.
      const refusing = isRest
        ? req.headers["x-mns-version"]
          ? "mns"
          : "sls"
        : req.headers["x-acs-version"] === "2018-12-01" && "cr";
      const answer = () =>
        typeof fault === "object" && refusing
          ? give(res, services.failure(refusing, fault.status, fault.code))
          : typeof fault === "object"
            ? fail(res, fault.status, fault.code, fault.message, fault.detail)
            : res.end("<html>");
      if (fault === "garbled" || (typeof fault === "object" && fault.applied)) {
        // Handle the request, and put this in the place of its answer.
        const end = () => {
          Reflect.deleteProperty(res, "end");
          Reflect.deleteProperty(res, "writeHead");
          answer();
          return res;
        };
        Object.assign(res, { end, writeHead: () => res });
      } else if (typeof fault === "object") return answer();
      if (typeof fault === "number")
        return fail(
          res,
          fault,
          fault === 429 ? "Throttling.Test" : fault >= 500 ? "ServiceUnavailable" : "BadRequest",
        );
      if (isRest) return rest(wire, res);
      if (action === "OSS") {
        const checked = verifyOss4(wire, REGION, ram.identify);
        if ("error" in checked) return fail(res, 403, checked.error);
        const md5 = req.headers["content-md5"];
        if (md5 && md5 !== createHash("md5").update(bytes).digest("base64"))
          return fail(res, 400, "InvalidDigest");
        return oss(req, res, url, bytes, checked.signer);
      }
      const { service } = operationOf(wire, REGION);
      const region = service === "vpc" ? settings.vpcRegion : REGION;
      // The signature says which host a request was meant for.
      const [meant] = hostsOf(service, region, ACCOUNT);
      const [problem] = protocolProblems({ ...wire, host: meant }, { region, account: ACCOUNT });
      if (problem) return fail(res, 400, "InvalidProtocol", problem);
      const token = req.headers["x-acs-security-token"];
      const checked = verifyAcs3({ ...wire, host: meant }, (accessKeyId) => {
        const known = ram.identify(accessKeyId);
        // The deployer may add a token to the account's key. Every other caller has exactly one.
        return known?.kind === "account" && token ? { ...known, token: String(token) } : known;
      });
      if ("error" in checked)
        return fail(res, checked.error.endsWith(".NotFound") ? 404 : 403, checked.error);
      const identity = checked.signer;
      const body = bytes.toString("utf8");
      if (service === "fc") {
        const name = functionOf(url.pathname)?.name ?? "*";
        const arn = `acs:fc:cn-hongkong:${ACCOUNT}:functions/${name}`;
        if (!allowed(identity, "fc:" + action, arn)) return fail(res, 403, "AccessDenied");
        if (action === "InvokeFunction") return invoke(req, url, bytes, res);
        return roa(action, url, body ? json.parse(JSON.parse(body)) : {}, res, method);
      }
      const form = Object.fromEntries(new URLSearchParams(body));
      const [unknown] = parameterProblems({ ...wire, host: meant }, region);
      if (unknown) return fail(res, 400, "InvalidParameter", unknown);
      if (services.has(service)) {
        const permitted = services
          .needsOf(service, action, form)
          .every((need) => allowed(identity, need.action, services.arnOf(service, need.resource)));
        if (!permitted) return fail(res, 403, "Forbidden.NoPermission");
        return give(res, services.rpc(service, action, form));
      }
      const resource = action === "AssumeRole" ? form.RoleArn : `acs:${service}:*:${ACCOUNT}:*`;
      if (action !== "GetCallerIdentity" && !allowed(identity, service + ":" + action, resource))
        return fail(res, 403, "NoPermission");
      if (service === "ram" || action === "AssumeRole") {
        const answer = ram.respond(action, form, identity);
        return res.writeHead(answer.status).end(JSON.stringify(answer.body));
      }
      return rpc(action, form, res);
    } catch {
      fail(res, 400, "InvalidMockRequest");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No test address");
  const credentials = {
    accessKeyId: root.accessKeyId,
    accessKeySecret: Redacted.make(root.secret),
    endpointOverride: "http://127.0.0.1:" + address.port,
  };
  return {
    actions,
    hosts,
    ram,
    services,
    decisions,
    handlers,
    invocations,
    functionEnvironment,
    objectActions,
    stalled: stalled.promise,
    specChanges,
    sslResponses,
    proxyStatusResponses,
    proxySslResponses,
    proxySslChanges,
    tagCalls,
    fc,
    dns,
    net,
    db,
    rules,
    buckets,
    credentials,
    faults,
    settings,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
