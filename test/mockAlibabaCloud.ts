import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { signAcs3Request } from "../src/Protocol/acs3.ts";
import { Redacted } from "effect";
import { z } from "zod";
import { element as el, parseXml, many } from "../src/Protocol/xml.ts";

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
const endpoint = "123456.cn-hongkong.fc.aliyuncs.com";
function route(action: string, vpcRegion: string) {
  if (action === "GetCallerIdentity") return ["2015-04-01", "sts.cn-hongkong.aliyuncs.com"];
  if (action.includes("SecurityGroup")) return ["2014-05-26", "ecs.cn-hongkong.aliyuncs.com"];
  if (/Vpc|VSwitch/.test(action)) return ["2016-04-28", `vpc.${vpcRegion}.aliyuncs.com`];
  if (/DBInstance|Database|Account|SecurityIps/.test(action))
    return ["2014-08-15", "rds.aliyuncs.com"];
  if (/DomainRecord|^DescribeDomains$/.test(action)) return ["2015-01-09", "alidns.aliyuncs.com"];
  return ["2023-03-30", endpoint];
}
const json = z.record(z.string(), z.unknown());
type Row = z.infer<typeof json>;
type Form = Record<string, string>;
type Bucket = {
  config: Map<string, string>;
  objects: Map<string, string>;
  acl: string;
  storage: string;
  redundancy: string;
};
const version = (s: string) => '"' + createHash("md5").update(s).digest("hex") + '"';
function fail(res: ServerResponse, status: number, Code: string) {
  res.writeHead(status);
  res.end(JSON.stringify({ Code, RequestId: "mock", Message: "simulated failure" }));
}

export async function mockAlibabaCloud() {
  const actions: string[] = [];
  const buckets = new Map<string, Bucket>();
  const fc = new Map<string, Row>(),
    dns = new Map<string, Form>(),
    net = new Map<string, Form>(),
    db = new Map<string, Form>();
  const rules = new Map<string, Form[]>();
  const tokens = new Map<string, string>();
  const faults = new Map<
    string,
    (number | { status: number; code: string } | "disconnect" | "stall" | "lostRelease")[]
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
  const tagCalls: Row[] = [];
  let serial = 0;
  const id = () => String(++serial);
  const settings = {
    ignoreConditions: false,
    vpcRegion: "cn-hongkong",
    emptyTagRoot: false,
    omitScaling: false,
    omitPrivileges: false,
    omitStorageType: false,
    lagSpec: false,
  };
  function oss(req: IncomingMessage, res: ServerResponse, url: URL, body: string) {
    const [, bucket, ...rest] = decodeURIComponent(url.pathname).split("/");
    const key = rest.join("/"),
      query = url.searchParams,
      sub = [...query.keys()][0] ?? "";
    const b = buckets.get(bucket),
      method = req.method;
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
      if (typeof fault === "object") return fail(res, fault.status, fault.code);
      if (typeof fault === "number") return fail(res, fault, "ServiceUnavailable");
      const current = b.objects.get(key);
      const match = req.headers["if-match"];
      if (
        !settings.ignoreConditions &&
        match &&
        (current === undefined || match !== version(current))
      )
        return fail(res, 412, "PreconditionFailed");
      if (method === "PUT") {
        if (
          !settings.ignoreConditions &&
          current !== undefined &&
          req.headers["x-oss-forbid-overwrite"] === "true"
        )
          return fail(res, 409, "FileAlreadyExists");
        b.objects.set(key, body);
        res.setHeader("ETag", version(body));
        return res.end();
      }
      if (method === "DELETE") {
        b.objects.delete(key);
        return res.end();
      }
      if (current === undefined) return fail(res, 404, "NoSuchKey");
      res.setHeader("ETag", version(current));
      return res.end(current);
    }
    if (query.has("list-type")) {
      const keys = [...b.objects.keys()]
        .filter((k) => k.startsWith(query.get("prefix") ?? ""))
        .toSorted();
      const start = Number(query.get("continuation-token") ?? 0),
        page = keys.slice(start, start + 3),
        more = start + page.length < keys.length;
      return res.end(
        "<ListBucketResult>" +
          el("IsTruncated", more) +
          (more ? el("NextContinuationToken", start + 3) : "") +
          page.map((k) => "<Contents>" + el("Key", k) + "</Contents>").join("") +
          "</ListBucketResult>",
      );
    }
    if (sub === "delete") {
      const list = z
        .object({
          Delete: z.object({ Object: many(z.object({ Key: z.string() })) }),
        })
        .parse(parseXml(body));
      return res.end(
        "<DeleteResult>" +
          list.Delete.Object.map(({ Key }) => {
            b.objects.delete(Key);
            return "<Deleted>" + el("Key", Key) + "</Deleted>";
          }).join("") +
          "</DeleteResult>",
      );
    }
    if (method === "DELETE") {
      if (sub) b.config.delete(sub);
      else if (b.objects.size) return fail(res, 409, "BucketNotEmpty");
      else buckets.delete(bucket);
      return res.end();
    }
    if (method === "PUT") {
      if (!sub) return fail(res, 409, "BucketAlreadyExists");
      if (sub === "acl") b.acl = String(req.headers["x-oss-acl"]);
      else {
        parseXml(body);
        b.config.set(sub, body);
      }
      return res.end();
    }
    if (sub === "bucketInfo")
      return res.end(
        "<BucketInfo><Bucket><Location>oss-cn-hongkong</Location>" +
          el("StorageClass", b.storage) +
          el("DataRedundancyType", b.redundancy) +
          "<AccessControlList>" +
          el("Grant", b.acl) +
          "</AccessControlList><ServerSideEncryptionRule><SSEAlgorithm>AES256</SSEAlgorithm></ServerSideEncryptionRule></Bucket></BucketInfo>",
      );
    if (sub === "tagging" && !b.config.has(sub))
      return res.end(
        settings.emptyTagRoot ? "<Tagging/>" : "<Tagging>\n  <TagSet>\n  </TagSet>\n</Tagging>",
      );
    if (!b.config.has(sub)) return fail(res, 404, "NoSuchConfiguration");
    return res.end(b.config.get(sub));
  }
  function roa(action: string, url: URL, p: Row, res: ServerResponse, method: string) {
    const path = url.pathname;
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
    if (p.triggerConfig) {
      const config = json.parse(JSON.parse(String(p.triggerConfig)));
      if ("jwtConfig" in config) return fail(res, 400, "InvalidJwtConfig");
      if (config.authType === "jwt") json.parse(JSON.parse(z.string().parse(config.authConfig)));
    }

    if (action.startsWith("Create")) {
      if (current) return fail(res, 409, "AlreadyExists");
      fc.set(key, {
        ...p,
        functionId: id(),
        state: "Active",
        lastModifiedTime: "2026-01-02T03:04:05Z",
        codeChecksum: null,
        functionArn: null,
        lastUpdateStatus: null,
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
    else if (action.startsWith("Delete")) fc.delete(key);
    else if (action.startsWith("Update")) Object.assign(current, p);
    return res.end(JSON.stringify(fc.get(key) ?? {}));
  }
  function rpc(action: string, p: Form, res: ServerResponse) {
    const ok = (data: unknown = {}) => res.end(JSON.stringify(data));
    if (action === "GetCallerIdentity") return ok({ AccountId: "123456" });
    if (action === "DescribeDomains")
      return ok({
        Domains: {
          Domain: [{ DomainName: "app" }, { DomainName: "example.app" }],
        },
        TotalCount: 2,
      });
    if (action === "DescribeDomainRecords" && p.SearchMode !== "COMBINATION")
      return fail(res, 400, "InvalidSearchMode");
    if (action === "DescribeDomainRecords")
      return ok({
        DomainRecords: {
          Record: [...dns.values()].filter(
            (r) => r.DomainName === p.DomainName && r.RR === p.RRKeyWord && r.Type === p.Type,
          ),
        },
        TotalCount: dns.size,
      });
    if (
      (action === "AddDomainRecord" || action === "UpdateDomainRecord") &&
      [...dns.values()].some(
        (r) =>
          r.DomainName === (p.DomainName ?? dns.get(p.RecordId)?.DomainName) &&
          ["RR", "Type", "Value", "TTL", "Line", "Priority"].every((k) => r[k] === p[k]),
      )
    )
      return fail(res, 400, "DomainRecordDuplicate");
    if (action === "AddDomainRecord") {
      const RecordId = id();
      dns.set(RecordId, { ...p, RecordId });
      return ok({ RecordId });
    }
    if (p.RecordId) {
      const r = dns.get(p.RecordId);
      if (!r) return fail(res, 400, "DomainRecordNotBelongToUser");
      if (action === "DeleteDomainRecord") dns.delete(p.RecordId);
      if (action === "UpdateDomainRecord") Object.assign(r, p);
      return ok(r);
    }
    if (action === "CreateDBInstance") {
      scaling.parse(JSON.parse(p.ServerlessConfig));
      const DBInstanceId = tokens.get(p.ClientToken) ?? "db-" + id();
      tokens.set(p.ClientToken, DBInstanceId);
      if (!db.has(DBInstanceId)) db.set(DBInstanceId, { ...p, DBInstanceId, SSLEnabled: "off" });
      return ok({ DBInstanceId });
    }
    if (p.DBInstanceId) {
      const r = db.get(p.DBInstanceId);
      if (!r) return fail(res, 404, "InvalidDBInstanceId.NotFound");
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
                            r.DBName && r.AccountPrivilege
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
            Database: r.DBName ? [{ DBName: r.DBName, DBStatus: "Running" }] : [],
          },
        });
      if (action === "DescribeDBInstanceSSL")
        return ok(
          sslResponses.shift() ?? {
            SSLEnabled: r.SSLEnabled,
            CAType: r.CAType,
            ConnectionString: r.ConnectionString,
            LastModifyStatus: r.LastModifyStatus,
          },
        );
      if (action === "ModifyDBInstanceSSL") {
        if (
          p.ConnectionString !== r.DBInstanceId + ".internal" ||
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
        const next = pending.get(p.DBInstanceId);
        if (next) {
          Object.assign(r, next);
          pending.delete(p.DBInstanceId);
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
                ConnectionString: r.DBInstanceId + ".internal",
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
    for (const kind of ["Vpc", "VSwitch", "SecurityGroup"]) {
      const field = kind + "Id";
      if (action === "Create" + kind) {
        const key = tokens.get(p.ClientToken) ?? kind + id();
        tokens.set(p.ClientToken, key);
        net.set(key, { ...p, [field]: key, Status: "Available" });
        return ok({ [field]: key });
      }
      const plural = kind === "VSwitch" ? "VSwitches" : kind + "s";
      if (action === "Describe" + plural) {
        const key = p.SecurityGroupIds
          ? z.array(z.string()).parse(JSON.parse(p.SecurityGroupIds))[0]
          : p[field];
        const row = net.get(key);
        return ok({ [plural]: { [kind]: row ? [row] : [] } });
      }
      if (action === "Modify" + kind + "Attribute") {
        Object.assign(net.get(p[field]) ?? {}, p);
        return ok();
      }
      if (action === "Delete" + kind) {
        net.delete(p[field]);
        return ok();
      }
    }
    const current = rules.get(p.SecurityGroupId) ?? [];
    if (action === "DescribeSecurityGroupAttribute")
      return ok({ Permissions: { Permission: current } });
    const sameRule = (r: Form) =>
      r.PortRange === p.PortRange &&
      r.IpProtocol === p.IpProtocol &&
      r.SourceCidrIp === p.SourceCidrIp;
    if (action === "AuthorizeSecurityGroup") {
      if (current.some(sameRule)) return fail(res, 400, "InvalidPermission.Duplicate");
      rules.set(p.SecurityGroupId, [
        ...current,
        {
          ...p,
          Policy: p.Policy === "drop" ? "Drop" : "Accept",
          Direction: "ingress",
        },
      ]);
      return ok();
    }
    if (action === "RevokeSecurityGroup") {
      rules.set(
        p.SecurityGroupId,
        current.filter(
          (r) => !sameRule(r) || r.Priority !== p.Priority || r.Policy.toLowerCase() !== p.Policy,
        ),
      );
      return ok();
    }
    return fail(res, 400, "UnexpectedAction");
  }
  const server = createServer(async (req, res) => {
    try {
      let body = "";
      req.setEncoding("utf8");
      for await (const chunk of req) body += chunk;
      const url = new URL(req.url ?? "/", "http://localhost");
      const action = String(req.headers["x-acs-action"] ?? "OSS");
      actions.push(action);
      const fault = faults.get(action)?.shift();
      if (fault === "disconnect") {
        req.socket.destroy();
        return;
      }
      if (typeof fault === "object") return fail(res, fault.status, fault.code);
      if (typeof fault === "number")
        return fail(
          res,
          fault,
          fault === 429 ? "Throttling.Test" : fault >= 500 ? "ServiceUnavailable" : "BadRequest",
        );
      if (
        !req.headers.authorization?.startsWith(
          action === "OSS" ? "OSS4-HMAC-SHA256" : "ACS3-HMAC-SHA256",
        )
      )
        return fail(res, 403, "Unsigned");
      if (
        action !== "OSS" &&
        req.headers["x-acs-content-sha256"] !== createHash("sha256").update(body).digest("hex")
      )
        return fail(res, 403, "PayloadMismatch");
      if (action === "OSS" && req.headers["x-oss-content-sha256"] !== "UNSIGNED-PAYLOAD")
        return fail(res, 403, "InvalidPayloadHeader");
      if (action === "OSS") return oss(req, res, url, body);
      const [apiVersion, host] = route(action, settings.vpcRegion);
      if (req.headers["x-acs-version"] !== apiVersion) return fail(res, 400, "InvalidVersion");
      const method = z.enum(["GET", "POST", "PUT", "DELETE"]).parse(req.method);
      const token = req.headers["x-acs-security-token"];
      const signature = signAcs3Request({
        ...credentials,
        method,
        host,
        action,
        version: apiVersion,
        nonce: String(req.headers["x-acs-signature-nonce"]),
        date: new Date(String(req.headers["x-acs-date"])),
        body,
        path: decodeURIComponent(url.pathname),
        query: Object.fromEntries(url.searchParams),
        headers: req.headers["content-type"]
          ? { "content-type": req.headers["content-type"] }
          : undefined,
        securityToken: typeof token === "string" ? Redacted.make(token) : undefined,
      });
      if (signature.headers.authorization !== req.headers.authorization)
        return fail(res, 403, "SignatureDoesNotMatch");
      if (apiVersion !== "2023-03-30" && (url.pathname !== "/" || method !== "POST"))
        return fail(res, 400, "InvalidRpc");
      if (req.headers["x-acs-version"] === "2023-03-30")
        return roa(action, url, body ? json.parse(JSON.parse(body)) : {}, res, method);
      return rpc(action, Object.fromEntries(new URLSearchParams(body)), res);
    } catch {
      fail(res, 400, "InvalidMockRequest");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No test address");
  const credentials = {
    accessKeyId: "test",
    accessKeySecret: Redacted.make(randomUUID()),
    endpointOverride: "http://127.0.0.1:" + address.port,
  };
  return {
    actions,
    objectActions,
    stalled: stalled.promise,
    specChanges,
    sslResponses,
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
