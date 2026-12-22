// Runs the built package against a fake `fetch` and keeps every request it
// sends. The package signs and routes them as it does in production: there is no
// endpoint override, and nothing between the client and the wire is replaced.
import { Context, Effect, Layer, Redacted } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { z } from "zod";

/**
 * @typedef {import("./wire.mjs").WireRequest & {
 *   from: string, protocol: string, region: string, account: string,
 * }} Captured `from` says what sent the request.
 */
const ACCOUNT = "123456";
/**
 * Where the package runs. The first caller has a long-lived key and does not
 * know its account, the second one is a role session.
 */
const PLACES = [
  { region: "cn-hongkong", accessKeyId: "audit-key", secret: "audit-secret" },
  {
    region: "ap-southeast-1",
    accessKeyId: "STS.audit",
    secret: "audit-session-secret",
    token: "audit-token",
    accountId: ACCOUNT,
  },
];
/** The callers of captured requests, for checking their signatures. @param {string} accessKeyId */
export const identify = (accessKeyId) => PLACES.find((p) => p.accessKeyId === accessKeyId);

/** @param {Uint8Array} bytes */
const textOf = (bytes) => new TextDecoder().decode(bytes);
/** Just enough of Alibaba Cloud to take the providers through a resource's life. */
function fakeCloud(region) {
  const stored = new Map();
  const answer = (body, status = 200, headers = {}) =>
    new Response(status === 204 ? null : body, { status, headers });
  const missing = (method, Code) =>
    answer(method === "HEAD" ? null : JSON.stringify({ Code, Message: "missing" }), 404);

  const rpc = (action) =>
    answer(JSON.stringify(action === "GetCallerIdentity" ? { AccountId: ACCOUNT } : {}));
  const fc = ({ method, path, body }) => {
    const sent = body.length && !path.endsWith("/invocations") ? JSON.parse(textOf(body)) : {};
    if (method === "POST" && !/\/(?:tags-v2|invocations)$/.test(path)) {
      const { functionName, aliasName, triggerName, domainName } = sent;
      const name = aliasName ?? triggerName ?? domainName ?? functionName;
      const row = { functionId: "id", triggerId: "id", state: "Active" };
      stored.set(`${path}/${name}`, { ...row, lastModifiedTime: "2026-01-01T00:00:00Z", ...sent });
    }
    if (method === "PUT") stored.set(path, { ...stored.get(path), ...sent });
    if (method === "GET" && !stored.has(path)) return missing(method, "NotFound");
    const row = stored.get(path) ?? {};
    if (method === "DELETE") stored.delete(path);
    return answer(JSON.stringify(row));
  };
  const oss = ({ method, host, path, search, body, headers }) => {
    const query = new URLSearchParams(search);
    const [name] = query.keys();
    const at = host + path + (path === "/" ? "?" + name : "");
    if (path === "/" && name === "bucketInfo")
      return answer(
        `<BucketInfo><Bucket><StorageClass>Standard</StorageClass><DataRedundancyType>LRS</DataRedundancyType><AccessControlList><Grant>private</Grant></AccessControlList><Location>oss-${region}</Location></Bucket></BucketInfo>`,
      );
    if (query.has("list-type"))
      return answer(
        '<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>one</Key><ETag>"tag"</ETag><Size>3</Size><LastModified>2026-01-01T00:00:00.000Z</LastModified><StorageClass>Standard</StorageClass></Contents></ListBucketResult>',
      );
    if (method === "POST")
      return answer(
        `<DeleteResult>${textOf(body)
          .match(/<Key>.*?<\/Key>/g)
          .map((key) => `<Deleted>${key}</Deleted>`)
          .join("")}</DeleteResult>`,
      );
    if (headers["x-oss-copy-source"])
      return answer(
        '<CopyObjectResult><ETag>"tag"</ETag><LastModified>2026-01-01T00:00:00.000Z</LastModified></CopyObjectResult>',
      );
    if (method === "PUT") stored.set(at, { body, headers });
    const row = stored.get(at);
    if (method === "DELETE") return (stored.delete(at), answer(null, 204));
    if (!row) return missing(method, "NoSuchKey");
    const kept = Object.entries(row.headers).filter(([k]) => /^(content-type|x-oss-meta-)/.test(k));
    return answer(method === "HEAD" ? null : row.body, 200, {
      ...Object.fromEntries(kept),
      etag: '"tag"',
    });
  };
  return (request) => {
    const action = request.headers["x-acs-action"];
    if (!action) return oss(request);
    return request.host.includes(".fc.") ? fc(request) : rpc(action);
  };
}

const inFunction = { functionName: "audit" };
/**
 * A create and an update of every resource whose requests differ by path or
 * query. Together with a read and a delete they send every operation once.
 */
const RESOURCES = {
  "Aliyun.FC.Function": [
    {
      ...inFunction,
      runtime: "nodejs22",
      handler: "index.handler",
      code: { zipFile: "UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==" },
      tags: { old: "1" },
    },
    { tags: { new: "2" } },
  ],
  "Aliyun.FC.Alias": [{ ...inFunction, aliasName: "live", versionId: "1" }, { versionId: "2" }],
  "Aliyun.FC.Trigger": [
    {
      ...inFunction,
      triggerName: "cron",
      triggerType: "timer",
      cronExpression: "@every 1h",
      payload: "",
    },
    { cronExpression: "@every 2h" },
  ],
  "Aliyun.FC.AsyncInvokeConfig": [
    { ...inFunction, maxAsyncRetryAttempts: 1 },
    { maxAsyncRetryAttempts: 2 },
  ],
  "Aliyun.FC.ConcurrencyConfig": [
    { ...inFunction, reservedConcurrency: 1 },
    { reservedConcurrency: 2 },
  ],
  "Aliyun.FC.CustomDomain": [
    { domainName: "audit.example.com", protocol: "HTTP", routeConfig: { routes: [] } },
    { protocol: "HTTP" },
  ],
  "Aliyun.OSS.Bucket": [
    {
      bucketName: "audit-bucket",
      tags: { a: "b" },
      cors: [{ allowedOrigins: ["*"], allowedMethods: ["GET"] }],
      lifecycle: [{ id: "old", prefix: "logs/", days: 1 }],
      forceDestroy: true,
    },
    { cors: [], lifecycle: [], tags: {} },
  ],
  "Aliyun.OSS.BucketObject": [
    { bucket: "audit-bucket", key: "a folder/one.txt", body: "one" },
    { body: "two", metadata: { by: "audit" } },
  ],
  "Aliyun.OSS.BucketPolicy": [
    {
      bucket: "audit-bucket",
      policy: {
        Version: "1",
        Statement: [
          {
            Effect: "Allow",
            Principal: ["123456"],
            Action: "oss:GetObject",
            Resource: "acs:oss:*:123456:audit-bucket/*",
          },
        ],
      },
    },
    {},
  ],
};
const bucket = { bucketName: "audit-bucket" };
const object = { key: "a folder/one+two.txt" };
const versioned = { ...object, versionId: "CAEQ/1+2=" };
/** Every binding: what it is bound to, and the requests to send. */
const BINDINGS = {
  "Aliyun.FC.InvokeFunction": [[inFunction], [{ payload: "{}" }, { invocationType: "Async" }]],
  "Aliyun.OSS.GetObject": [[bucket], [{ ...object, range: "bytes=0-1" }, versioned]],
  "Aliyun.OSS.HeadObject": [[bucket], [object, versioned]],
  "Aliyun.OSS.PutObject": [
    [bucket],
    [{ ...object, body: "text", contentType: "text/plain", forbidOverwrite: true }],
  ],
  "Aliyun.OSS.DeleteObject": [[bucket], [object, versioned]],
  "Aliyun.OSS.DeleteObjects": [[bucket], [{ keys: ["one", "two"] }]],
  "Aliyun.OSS.ListObjectsV2": [[bucket], [{ prefix: "a folder/", maxKeys: 5 }]],
  "Aliyun.OSS.CopyObject": [
    [bucket, { bucketName: "audit-copy" }],
    [{ ...object, sourceKey: object.key, sourceVersionId: versioned.versionId }],
  ],
  "Aliyun.OSS.PresignGetObject": [[bucket], [object, versioned]],
  "Aliyun.OSS.PresignPutObject": [[bucket], [{ ...object, contentType: "text/plain" }]],
};
/** The method of a URL that a binding signs and does not call. */
const PRESIGNED = { "Aliyun.OSS.PresignGetObject": "GET", "Aliyun.OSS.PresignPutObject": "PUT" };

/** @param {string} url @param {RequestInit} init @returns {Promise<Omit<Captured, "from" | "region" | "account">>} */
async function onWire(url, init) {
  const { protocol, host, pathname, search } = new URL(url);
  return {
    protocol,
    method: init.method ?? "GET",
    host,
    path: pathname,
    search: search.slice(1),
    // `fetch` takes the host from the URL, whatever the headers say.
    headers: { ...init.headers, host },
    body: new Uint8Array(init.body ? await new Response(init.body).arrayBuffer() : 0),
  };
}

/**
 * Send every operation the package has, from two regions.
 * @param {any} root The built package.
 * @param {{ service: string, action: string }[]} calls The RPC operations in src/. They all
 *   look the same on the wire, so each is sent through the client itself.
 * @returns {Promise<{ requests: Captured[], problems: string[] }>}
 */
export async function captureRequests(root, calls) {
  const requests = [];
  const problems = [];
  const original = globalThis.fetch;
  for (const { region, accessKeyId, secret, token, accountId } of PLACES) {
    const cloud = fakeCloud(region);
    let from = "";
    const keep = (request) => {
      const captured = { ...request, from, region, account: ACCOUNT };
      requests.push(captured);
      return captured;
    };
    globalThis.fetch = async (url, init) => cloud(keep(await onWire(String(url), init ?? {})));
    const environment = root.AliyunEnvironment.layer({
      accessKeyId,
      accessKeySecret: Redacted.make(secret),
      ...(token ? { securityToken: Redacted.make(token) } : {}),
      region,
      accountId,
    });
    const program = Effect.gen(function* () {
      const context = yield* Layer.build(
        root.resources.pipe(
          Layer.provideMerge(environment),
          Layer.provideMerge(FetchHttpClient.layer),
        ),
      );
      const attempt = (name, effect) => {
        from = name;
        return effect.pipe(
          Effect.provide(context),
          Effect.catchCause((cause) =>
            Effect.sync(() => void problems.push(`${name} could not be run: ${cause}`)),
          ),
        );
      };
      const registry = context.mapUnsafe;
      for (const { service, action } of calls)
        yield* attempt(
          `${service} ${action}`,
          Effect.gen(function* () {
            const client = yield* Context.get(context, root.AliyunEnvironment)();
            yield* client.rpc(service, action, { Id: "audit id", Text: "a+b=c&d*~" }, z.unknown());
          }),
        );
      for (const [id, [first, change]] of Object.entries(RESOURCES)) {
        const provider = registry.get(id);
        const same = { id: "Audit", instanceId: "audit", bindings: [] };
        const second = { ...first, ...change };
        yield* attempt(
          id,
          Effect.gen(function* () {
            const made = yield* provider.reconcile({ ...same, news: first });
            const output = yield* provider.reconcile({
              ...same,
              news: second,
              olds: first,
              output: made,
            });
            yield* provider.read({ ...same, olds: second, output });
            yield* provider.delete({ ...same, olds: second, output });
          }),
        );
      }
      for (const [id, [targets, sent]] of Object.entries(BINDINGS))
        for (const request of sent)
          yield* attempt(
            id,
            Effect.gen(function* () {
              if (id === "Aliyun.OSS.GetObject" || id === "Aliyun.OSS.HeadObject")
                yield* put(registry, targets[0], request.key);
              const call = yield* registry.get(id)(...targets, { versioned: true });
              const result = yield* call(request);
              const method = PRESIGNED[id];
              const headers = request.contentType && { "content-type": request.contentType };
              if (method) keep(yield* Effect.promise(() => onWire(result, { method, headers })));
            }),
          );
      for (const id of registry.keys())
        if (/^Aliyun\.(?:FC|OSS)\./.test(id) && !RESOURCES[id] && !BINDINGS[id])
          problems.push(`scripts/lib/capture.mjs does not send the requests of ${id}`);
    });
    try {
      await Effect.runPromise(Effect.scoped(program));
    } finally {
      globalThis.fetch = original;
    }
  }
  return { requests, problems };
}
const put = (registry, target, key) =>
  registry
    .get("Aliyun.OSS.PutObject")(target)
    .pipe(Effect.flatMap((call) => call({ key, body: "text" })));
