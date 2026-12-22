// Runs the built package against a fake `fetch` and keeps every request it
// sends. The package signs and routes them as it does in production: there is no
// endpoint override, and nothing between the client and the wire is replaced.
import * as Alchemist from "alchemy/Alchemist";
import { AuthProvidersLive } from "alchemy/Auth/AuthProvider";
import { Stack } from "alchemy/Stack";
import { Stage } from "alchemy/Stage";
import { Context, Effect, Layer, Redacted, References } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { z } from "zod";
import { operationOf } from "./official.mjs";
import { emulateServices } from "./services.mjs";
import {
  ACCOUNT,
  BUCKET,
  CALLS,
  idOf,
  KEY,
  NETWORK,
  OBJECT_PATH,
  RECEIPT,
  RESOURCES,
  RPC,
  SECRETS,
} from "./scenarios.mjs";

/**
 * @typedef {import("./wire.mjs").WireRequest & {
 *   from: string, protocol: string, region: string, account: string,
 * }} Captured `from` says what sent the request.
 */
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
/** Where every scenario runs. */
export const REGIONS = PLACES.map(({ region }) => region);
/** The callers of captured requests, for checking their signatures. @param {string} accessKeyId */
export const identify = (accessKeyId) => PLACES.find((p) => p.accessKeyId === accessKeyId);

/** @param {Uint8Array} bytes */
const textOf = (bytes) => new TextDecoder().decode(bytes);
/** What the scenarios expect to find. */
function furnish(services, region) {
  for (const id of [KEY, "key-other"]) services.addKey(id);
  const at = { search: "", headers: {} };
  const secret = { SecretName: "audit-secret", VersionId: "1", SecretData: "text" };
  const put = (path, body) => services.mns({ ...at, method: "PUT", path, body });
  const post = (host, path, body) =>
    services.sls({ ...at, method: "POST", host, path, body: JSON.stringify(body) });
  const logs = `${region}.log.aliyuncs.com`;
  const store = (logstoreName) => ({ logstoreName, ttl: 1, shardCount: 1 });
  const answers = [
    services.rpc("kms", "CreateSecret", secret),
    // Not under the prefix of the stack that loads its secrets, or too deep under it.
    ...["other-secret", "audit-nested/secret"].map((SecretName) =>
      services.rpc("kms", "CreateSecret", { ...secret, SecretName }),
    ),
    services.rpc("cr", "CreateNamespace", {
      InstanceId: "cri-audit",
      NamespaceName: "audit-space",
    }),
    put("/queues/audit-queue", '<Queue xmlns="mns"></Queue>'),
    put("/topics/audit-topic", '<Topic xmlns="mns"></Topic>'),
    post(logs, "/", { projectName: "audit-project" }),
    post("audit-project." + logs, "/logstores", store("audit-store")),
    post("audit-project." + logs, "/logstores", store("audit-bare")),
    post("audit-project." + logs, "/logstores/audit-store/index", { line: {} }),
  ];
  for (const row of NETWORK) services.net.set(Object.values(row)[0], { ...row });
  for (const { status, body } of answers)
    if (status >= 300) throw new Error("The scenarios have nothing to work on: " + body);
  // Longer than the scenarios take on the slowest machine.
  const NextVisibleTime = Date.now() + 86_400_000;
  for (const ReceiptHandle of [RECEIPT, RECEIPT])
    services.queues.get("audit-queue").messages.push({ ReceiptHandle, NextVisibleTime });
}
/** As much of RAM as a role needs that a resource creates and deletes. */
function emulateRoles() {
  const roles = new Map(),
    policies = new Map();
  const roleOf = (name) => roles.get(name) ?? { Code: "EntityNotExist.Role" };
  const policyOf = (name) => policies.get(name) ?? { Code: "EntityNotExist.Policy" };
  const view = (role) => (role.Code ? role : { Role: { ...role, attached: undefined } });
  return {
    GetRole: ({ RoleName }) => view(roleOf(RoleName)),
    CreateRole({ RoleName, ...rest }) {
      const Arn = `acs:ram::${ACCOUNT}:role/${RoleName.toLowerCase()}`;
      const row = { RoleId: "1", RoleName, Arn, MaxSessionDuration: "3600", ...rest };
      roles.set(RoleName, { ...row, attached: new Set() });
      return view(roles.get(RoleName));
    },
    DeleteRole: ({ RoleName }) => (roles.delete(RoleName), {}),
    GetPolicy: ({ PolicyName }) => policyOf(PolicyName),
    CreatePolicy({ PolicyName, PolicyDocument, Description }) {
      const version = { VersionId: "v1", IsDefaultVersion: true, PolicyDocument };
      const Policy = { PolicyName, PolicyType: "Custom", Description, DefaultVersion: "v1" };
      policies.set(PolicyName, { Policy, DefaultPolicyVersion: version });
      return { Policy };
    },
    ListPolicyVersions({ PolicyName }) {
      const { DefaultPolicyVersion: version, Code } = policyOf(PolicyName);
      return Code ? { Code } : { PolicyVersions: { PolicyVersion: [version] } };
    },
    DeletePolicy: ({ PolicyName }) => (policies.delete(PolicyName), {}),
    AttachPolicyToRole: ({ RoleName, PolicyName }) => (
      roleOf(RoleName).attached.add(PolicyName),
      {}
    ),
    DetachPolicyFromRole: ({ RoleName, PolicyName }) => (
      roleOf(RoleName).attached.delete(PolicyName),
      {}
    ),
    ListPoliciesForRole({ RoleName }) {
      const { attached, Code } = roleOf(RoleName);
      if (Code) return { Code };
      const Policy = [...attached].map((PolicyName) => ({ PolicyName, PolicyType: "Custom" }));
      return { Policies: { Policy } };
    },
    ListEntitiesForPolicy({ PolicyName }) {
      const Role = [...roles.values()].filter(({ attached }) => attached.has(PolicyName));
      return { Roles: { Role: Role.map(({ RoleName }) => ({ RoleName })) } };
    },
    ListPolicies: () => ({
      Policies: { Policy: [...policies.values()].map(({ Policy }) => Policy) },
      IsTruncated: false,
    }),
  };
}
/** Just enough of Alibaba Cloud to take the providers through a resource's life. */
function fakeCloud(region) {
  const services = emulateServices({ region, account: ACCOUNT });
  furnish(services, region);
  const stored = new Map([
    [`${BUCKET}.oss-${region}.aliyuncs.com${OBJECT_PATH}`, { body: "text", headers: {} }],
  ]);
  const answer = (body, status = 200, headers = {}) =>
    new Response(status === 204 ? null : body, { status, headers });
  const missing = (method, Code) =>
    answer(method === "HEAD" ? null : JSON.stringify({ Code, Message: "missing" }), 404);

  const ram = emulateRoles();
  const rpc = (action, form) => {
    if (action === "GetCallerIdentity") return answer(JSON.stringify({ AccountId: ACCOUNT }));
    const { Code, ...data } = form && Object.hasOwn(ram, action) ? ram[action](form) : {};
    return Code ? missing("POST", Code) : answer(JSON.stringify(data));
  };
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
  const given = ({ status, body, headers }) => answer(body, status, headers);
  return (request, from) => {
    const { headers, host } = request;
    if (headers["x-mns-version"]) return given(services.mns(request));
    if (headers["x-log-apiversion"]) return given(services.sls(request));
    const action = headers["x-acs-action"];
    if (!action) return oss(request);
    if (host.includes(".fc.")) return fc(request);
    // An operation on its own has the parameters of no real one.
    if (!from.startsWith("Aliyun.")) return rpc(action);
    const form = Object.fromEntries(new URLSearchParams(textOf(request.body)));
    const { service } = operationOf(request, region);
    return services.has(service) ? given(services.rpc(service, action, form)) : rpc(action, form);
  };
}

/** Run an effect with these variables, and none that whoever runs this has for Alibaba Cloud. */
const withEnvironment = (variables) => (effect) =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const before = { ...process.env };
      for (const name of Object.keys(before))
        if (name.startsWith("ALIBABA_CLOUD_")) delete process.env[name];
      Object.assign(process.env, variables);
      return before;
    }),
    () => effect,
    (before) =>
      Effect.sync(() => {
        for (const name of Object.keys(variables)) delete process.env[name];
        Object.assign(process.env, before);
      }),
  );

/** @param {string} url @param {RequestInit} init @returns {Promise<Omit<Captured, "from" | "region" | "account">>} */
async function onWire(url, init) {
  const at = Date.now();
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
    // Signatures expire, and nobody knows how much later they are checked.
    at,
  };
}

/**
 * Send every operation the package has, from two regions. The scenarios are in
 * scenarios.mjs, and `from` is the name of the one that sent a request.
 * @param {any} root The built package.
 * @param {{ service: string, action: string }[]} calls The RPC operations in src/, once each. They all
 *   look the same on the wire, so each is sent through the client itself.
 * @returns {Promise<{ requests: Captured[], problems: string[] }>}
 */
export async function captureRequests(root, calls) {
  const requests = [];
  const problems = [];
  const environmentOf = (context) => Context.get(context, root.AliyunEnvironment);
  const original = globalThis.fetch;
  for (const { region, accessKeyId, secret, token, accountId } of PLACES) {
    const cloud = fakeCloud(region);
    let from = "";
    const keep = (request) => {
      const captured = { ...request, from, region, account: ACCOUNT };
      requests.push(captured);
      return captured;
    };
    globalThis.fetch = async (url, init) =>
      cloud(keep(await onWire(String(url), init ?? {})), from);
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
          // Providers derive names in RAM from these.
          Effect.provideService(Stack, { name: "audit" }),
          Effect.provideService(Stage, "audit"),
          Effect.catchCause((cause) =>
            Effect.sync(() => void problems.push(`${name} could not be run: ${cause}`)),
          ),
        );
      };
      const registry = context.mapUnsafe;
      // A client that does not know its account asks before its first FC request. There
      // is one for the ambient region and one for each region that is named.
      yield* attempt(
        "the account of the caller",
        Effect.forEach([undefined, region], (where) =>
          Effect.flatMap(environmentOf(context)(where), (client) => client.accountId),
        ),
      );
      for (const { service, action } of calls)
        yield* attempt(
          `${service} ${action}`,
          Effect.gen(function* () {
            const client = yield* environmentOf(context)();
            yield* client.rpc(service, action, RPC.params, z.unknown());
          }),
        );
      for (const [name, scenario] of Object.entries(RESOURCES)) {
        const provider = registry.get(idOf(name));
        const { instanceId = "audit", create, update, revive } = scenario;
        const same = { id: "Audit", instanceId, bindings: [] };
        yield* attempt(
          name,
          Effect.gen(function* () {
            let olds = create;
            let output = yield* provider.reconcile({ ...same, news: olds });
            for (const change of [update].flat()) {
              const news = { ...olds, ...change };
              output = yield* provider.reconcile({ ...same, news, olds, output });
              olds = news;
            }
            yield* provider.read({ ...same, olds, output });
            yield* provider.delete({ ...same, olds, output });
            if (!revive) return;
            // What is only scheduled for its deletion comes back.
            output = yield* provider.reconcile({ ...same, news: olds, olds, output });
            yield* provider.delete({ ...same, olds, output });
          }),
        );
      }
      // The secrets of a stack come before its providers, with the login of the environment.
      const env = {
        CI: "true",
        ALIBABA_CLOUD_ACCESS_KEY_ID: accessKeyId,
        ALIBABA_CLOUD_ACCESS_KEY_SECRET: secret,
        ALIBABA_CLOUD_REGION_ID: region,
        ...(token ? { ALIBABA_CLOUD_SECURITY_TOKEN: token } : {}),
      };
      for (const [name, { options }] of Object.entries(SECRETS))
        yield* attempt(
          name,
          Effect.scoped(Layer.build(root.Secrets(options).layer)).pipe(
            withEnvironment(env),
            Effect.provideService(References.MinimumLogLevel, "Error"),
            Effect.provide(Layer.merge(Alchemist.layer(), AuthProvidersLive)),
          ),
        );
      for (const [name, { to, request, sends, headers, presigned }] of Object.entries(CALLS))
        yield* attempt(
          name,
          Effect.gen(function* () {
            const call = yield* registry.get(idOf(name))(...to, { versioned: true });
            const result = yield* call(request);
            const [, method] = sends.split(" ");
            if (presigned) keep(yield* Effect.promise(() => onWire(result, { method, headers })));
          }),
        );
      for (const id of registry.keys())
        if (
          /^Aliyun\.(?:FC|OSS|KMS|MNS|SLS|CAS|CR|VPC|KVStore|DNS)\./.test(id) &&
          !RESOURCES[id] &&
          !CALLS[id]
        )
          problems.push(`scripts/lib/scenarios.mjs has no scenario for ${id}`);
    });
    try {
      await Effect.runPromise(Effect.scoped(program));
    } finally {
      globalThis.fetch = original;
    }
  }
  return { requests, problems };
}
