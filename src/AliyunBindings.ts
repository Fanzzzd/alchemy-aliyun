import * as Binding from "alchemy/Binding";
import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
// Declares globalThis.__ALCHEMY_RUNTIME__, which bundlers replace with true.
import type {} from "alchemy/Phase";
import { isResourceOfType, type ResourceLike } from "alchemy/Resource";
import { CurrentRuntimeContext, unpackEnvValue } from "alchemy/RuntimeContext";
import { Context, Effect, Option, Redacted } from "effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { HttpClient } from "effect/http/HttpClient";
import { z } from "zod";
import { parseAcsArn } from "./Arn.js";
import { normalizeCredentials, type Credentials } from "./AuthProvider.js";
import { AliyunEnvironment } from "./Environment.js";
import { AliyunCredentialsError } from "./Errors.js";
import type { Client } from "./Protocol/client.js";
import { connect } from "./Protocol/connect.js";
import { AccessKey } from "./RAM/AccessKey.js";
import { Policy } from "./RAM/Policy.js";
import type { RamPolicyStatement } from "./RAM/PolicyDocument.js";
import { Role } from "./RAM/Role.js";
import { User } from "./RAM/User.js";
import { UserPolicyAttachment } from "./RAM/UserPolicyAttachment.js";
import { DEFAULT_ALIYUN_REGION } from "./Region.js";

/** What a binding attaches to its host. */
export interface HostBinding {
  /** The RAM statements the binding needs. */
  readonly policyStatements?: Input<RamPolicyStatement>[];
  /** Environment variables the binding reads at runtime. */
  readonly env?: Record<string, unknown>;
}

/**
 * Environment variables holding the key Alchemy creates for a host that does
 * not run as a RAM role. Only {@link Bind} sets them, and only on that path.
 */
export const HOST_ENV = {
  accessKeyId: "ALCHEMY_ALIYUN_ACCESS_KEY_ID",
  accessKeySecret: "ALCHEMY_ALIYUN_ACCESS_KEY_SECRET",
  roleArn: "ALCHEMY_ALIYUN_ROLE_ARN",
  region: "ALCHEMY_ALIYUN_REGION",
} as const;

type BindTarget = {
  bind: (
    label: TemplateStringsArray,
    ...args: unknown[]
  ) => (data: HostBinding) => Effect.Effect<void>;
};
/**
 * The resource that takes a host's RAM statements, or `undefined` when the host
 * has no RAM role: an `Aliyun.FC.Function` and an `Aliyun.RAM.Role` take them
 * directly, and any other host that declares a `ramRole` prop has them put on
 * that role. Deploy-time only: it reads the host's props.
 */
const roleTarget = (host: ResourceLike): ResourceLike | undefined => {
  if (host.Type === "Aliyun.FC.Function" || host.Type === "Aliyun.RAM.Role") return host;
  const declared: unknown = host.Props?.ramRole;
  if (declared === undefined || declared === null) return undefined;
  return isResourceOfType(declared, "Aliyun.RAM.Role") ? (declared as ResourceLike) : host;
};
/** Whether a host runs as a RAM role, so its bindings need no access key. */
export const runsAsRamRole = (host: ResourceLike): boolean => roleTarget(host) !== undefined;

/** Label a binding `Allow(<host>, <label>)`. */
const labelled = (label: TemplateStringsArray): TemplateStringsArray => {
  const strings = ["Allow(", ", " + label[0], ...label.slice(1)];
  strings[strings.length - 1] += ")";
  return Object.assign(strings, { raw: strings });
};

/** The signature {@link Bind} yields. */
export type BindHost = (
  label: TemplateStringsArray,
  ...args: unknown[]
) => (data: HostBinding) => Effect.Effect<void>;

/**
 * The `bind` for a binding's layer. Yield it while the layer is built and call
 * it at deploy time only. What it does depends on the host:
 *
 * - a host that runs as a RAM role takes the statements on that role. No key is
 *   created, and the host's own STS credentials sign the calls;
 * - any other host (a Cloudflare Worker, a server elsewhere) gets a RAM role
 *   for the statements and a RAM user whose one permission is `sts:AssumeRole`
 *   on that role. The user's access key goes into the host's environment;
 * - without a host (a script, a deploy-time action) nothing is bound and calls
 *   use the deployer's credentials.
 *
 * ```ts
 * Effect.gen(function* () {
 *   const bind = yield* AliyunBindings.Bind;
 *   return Effect.fn(function* (bucket: OSS.Bucket) {
 *     yield* bind`Aliyun.OSS.PutObject(${bucket})`({
 *       policyStatements: [ … ],
 *     });
 *     …
 *   });
 * })
 * ```
 */
export const Bind: Effect.Effect<BindHost> = Effect.gen(function* () {
  // A deployed bundle binds nothing, so it does not need the RAM resources.
  if (globalThis.__ALCHEMY_RUNTIME__) return () => () => Effect.void;
  const RamRole = yield* Role;
  const RamPolicy = yield* Policy;
  const RamUser = yield* User;
  const RamAccessKey = yield* AccessKey;
  const RamAttachment = yield* UserPolicyAttachment;

  return (label: TemplateStringsArray, ...args: unknown[]) =>
    Effect.fn(function* (data: HostBinding) {
      const host = yield* Binding.Host;
      if (host === undefined) return;
      const allow = (target: unknown, binding: HostBinding) =>
        (target as BindTarget).bind(labelled(label), host, ...args)(binding);
      const { policyStatements = [], env = {} } = data;

      const target = roleTarget(host);
      if (target) {
        if (target.Type !== "Aliyun.RAM.Role") return yield* allow(target, data);
        if (policyStatements.length) yield* allow(target, { policyStatements });
        // A role runs no code, so only its host can take the environment.
        if (target !== host && Object.keys(env).length) yield* allow(host, { env });
        return;
      }

      const id = host.LogicalId;
      const user = yield* RamUser(`${id}User`, {
        comments: "Created by Alchemy. May only assume the role of its host.",
      });
      const role = yield* RamRole(`${id}Role`, {
        assumeRolePolicyDocument: {
          Version: "1",
          Statement: [{ Effect: "Allow", Action: "sts:AssumeRole", Principal: { RAM: user.arn } }],
        },
      });
      if (policyStatements.length) yield* allow(role, { policyStatements });
      const policy = yield* RamPolicy(`${id}AssumeRole`, {
        document: {
          Version: "1",
          Statement: [{ Effect: "Allow", Action: "sts:AssumeRole", Resource: role.arn }],
        },
      });
      const attachment = yield* RamAttachment(`${id}AssumeRoleAttachment`, {
        userName: user.userName,
        policyName: policy.policyName,
      });
      const key = yield* RamAccessKey(`${id}AccessKey`, { userName: user.userName });

      const bound: Record<string, Output.Output<unknown>> = {
        [HOST_ENV.accessKeyId]: key.accessKeyId,
        [HOST_ENV.accessKeySecret]: key.accessKeySecret,
        // Wait for the attachment, or the host could start before it may assume the role.
        [HOST_ENV.roleArn]: Output.all(role.arn, attachment.policyName).pipe(
          Output.map(([arn]) => arn),
        ),
        [HOST_ENV.region]: Output.fromEffect(deployRegion),
      };
      for (const [name, value] of Object.entries(env))
        bound[name] = Output.isOutput(value) ? value : Output.literal(value);
      const runtime = yield* CurrentRuntimeContext;
      if (runtime)
        yield* Effect.forEach(Object.entries(bound), ([name, value]) => runtime.set(name, value), {
          discard: true,
        });
      else yield* allow(host, { env: bound });
    });
});
const deployRegion = Effect.serviceOption(AliyunEnvironment).pipe(
  Effect.flatMap(
    Option.match({
      onNone: () => Effect.succeed(DEFAULT_ALIYUN_REGION),
      onSome: (client) => client().pipe(Effect.map((c) => c.region)),
    }),
  ),
  Effect.orDie,
);

/**
 * The parts of a Function Compute handler's `context` argument that identify
 * the caller. Its credentials are fresh on every invocation.
 */
export interface FcInvocationContext {
  readonly credentials: {
    readonly accessKeyId: string;
    readonly accessKeySecret: string;
    readonly securityToken?: string;
  };
  readonly region?: string;
  readonly accountId?: string;
}
/**
 * The current Function Compute invocation. Provide it per invocation to sign
 * with the credentials in the handler's `context` instead of the environment:
 *
 * ```ts
 * export const handler = (event, context) =>
 *   program.pipe(
 *     Effect.provideService(AliyunBindings.FcInvocation, context),
 *     Effect.runPromise,
 *   );
 * ```
 */
export class FcInvocation extends Context.Service<FcInvocation, FcInvocationContext>()(
  "Aliyun/FC/Invocation",
) {}

const assumed = z.object({
  Credentials: z.object({
    AccessKeyId: z.string(),
    AccessKeySecret: z.string(),
    SecurityToken: z.string(),
    Expiration: z.string(),
  }),
});
/** Assume the role again this long before its session ends. */
const REFRESH_MILLIS = 5 * 60_000;
const SESSION_SECONDS = 3600;
const credentialsError = (message: string) => new AliyunCredentialsError({ message });

/**
 * Build a resolver of runtime clients. It captures the host's runtime context
 * once and keeps clients and assumed sessions until they change or expire.
 */
export const makeClientResolver = Effect.gen(function* () {
  const runtime = yield* CurrentRuntimeContext;
  const captured = yield* Effect.serviceOption(AliyunEnvironment);
  const provided = yield* Effect.serviceOption(HttpClient);
  const http = Option.isSome(provided)
    ? provided.value
    : yield* Effect.provide(HttpClient, FetchHttpClient.layer);
  const clients = new Map<string, { key: string; client: Client }>();
  let session: { key: string; credentials: Credentials; expiresAt: number } | undefined;

  const read = (name: string) => globalThis.process?.env[name]?.trim() || undefined;
  // A host with a runtime context packs what Bind gave it. Another host writes it as is.
  const readBound = Effect.fn(function* (name: string) {
    const bound: unknown = runtime ? yield* runtime.get<unknown>(name) : undefined;
    const value = bound ?? unpackEnvValue<unknown>(read(name));
    const plain = Redacted.isRedacted(value) ? Redacted.value(value) : value;
    return typeof plain === "string" && plain ? plain : read(name);
  });
  const connected = Effect.fn(function* (credentials: Credentials, region?: string) {
    const c = normalizeCredentials(credentials);
    const at = region?.trim() || c.region || DEFAULT_ALIYUN_REGION;
    const token = c.securityToken ? Redacted.value(c.securityToken) : "";
    const key = [c.accessKeyId, token, c.endpointOverride].join("\n");
    const cached = clients.get(at);
    if (cached?.key === key) return cached.client;
    const client = yield* connect(http, c, at);
    clients.set(at, { key, client });
    return client;
  });

  // The key Alchemy put in the host may do nothing but assume the host's role.
  const fromHostKey = Effect.fn(function* (region?: string) {
    const accessKeyId = yield* readBound(HOST_ENV.accessKeyId);
    if (!accessKeyId) return;
    const secret = yield* readBound(HOST_ENV.accessKeySecret);
    const roleArn = yield* readBound(HOST_ENV.roleArn);
    const home = (yield* readBound(HOST_ENV.region)) ?? DEFAULT_ALIYUN_REGION;
    if (!secret || !roleArn)
      return yield* credentialsError(
        `${HOST_ENV.accessKeyId} needs ${HOST_ENV.accessKeySecret} and ${HOST_ENV.roleArn}`,
      );
    const accountId = yield* Effect.try({
      try: () => parseAcsArn(roleArn).accountId,
      catch: () => credentialsError(`${HOST_ENV.roleArn} is not a RAM role`),
    });
    const endpointOverride = read("ALIBABA_CLOUD_ENDPOINT_OVERRIDE");
    const key = accessKeyId + "\n" + roleArn;
    if (session?.key !== key || session.expiresAt - REFRESH_MILLIS <= Date.now()) {
      const sts = yield* connect(
        http,
        { accessKeyId, accessKeySecret: Redacted.make(secret), accountId, endpointOverride },
        home,
      );
      const { Credentials: row } = yield* sts
        .rpc(
          "sts",
          "AssumeRole",
          {
            RoleArn: roleArn,
            RoleSessionName: "alchemy-aliyun",
            DurationSeconds: SESSION_SECONDS,
          },
          assumed,
        )
        .pipe(Effect.mapError((e) => credentialsError("Could not assume the role: " + e.message)));
      const expiresAt = Date.parse(row.Expiration);
      session = {
        key,
        expiresAt: Number.isNaN(expiresAt) ? Date.now() + SESSION_SECONDS * 1000 : expiresAt,
        credentials: {
          accessKeyId: row.AccessKeyId,
          accessKeySecret: Redacted.make(row.AccessKeySecret),
          securityToken: Redacted.make(row.SecurityToken),
          accountId,
          region: home,
          endpointOverride,
        },
      };
    }
    return yield* connected(session.credentials, region);
  });

  // Function Compute puts the STS credentials of the function's role here.
  const fromEnvironment = Effect.fn(function* (region?: string) {
    const accessKeyId = read("ALIBABA_CLOUD_ACCESS_KEY_ID");
    const secret = read("ALIBABA_CLOUD_ACCESS_KEY_SECRET");
    if (!accessKeyId || !secret) return;
    const token = read("ALIBABA_CLOUD_SECURITY_TOKEN");
    return yield* connected(
      {
        accessKeyId,
        accessKeySecret: Redacted.make(secret),
        securityToken: token ? Redacted.make(token) : undefined,
        accountId: read("FC_ACCOUNT_ID") ?? read("ALIBABA_CLOUD_ACCOUNT_ID"),
        region: read("FC_REGION") ?? read("ALIBABA_CLOUD_REGION_ID"),
        endpointOverride: read("ALIBABA_CLOUD_ENDPOINT_OVERRIDE"),
      },
      region,
    );
  });

  return Effect.fn(function* (region?: string) {
    const invocation = yield* Effect.serviceOption(FcInvocation);
    if (Option.isSome(invocation)) {
      const { credentials, accountId, region: home } = invocation.value;
      return yield* connected(
        {
          accessKeyId: credentials.accessKeyId,
          accessKeySecret: Redacted.make(credentials.accessKeySecret),
          securityToken: credentials.securityToken
            ? Redacted.make(credentials.securityToken)
            : undefined,
          accountId,
          region: home,
          endpointOverride: read("ALIBABA_CLOUD_ENDPOINT_OVERRIDE"),
        },
        region,
      );
    }
    const ambient = yield* Effect.serviceOption(AliyunEnvironment);
    const environment = Option.getOrUndefined(Option.isSome(ambient) ? ambient : captured);
    // While deploying, the deployer's environment decides. Variables such as
    // ALIBABA_CLOUD_ACCESS_KEY_ID in the shell may belong to another account.
    const deployed = Boolean(
      globalThis.__ALCHEMY_RUNTIME__ || globalThis.process?.env.FC_FUNCTION_NAME,
    );
    if (environment && !deployed) return yield* environment(region);
    const client = (yield* fromHostKey(region)) ?? (yield* fromEnvironment(region));
    if (client) return client;
    if (environment) return yield* environment(region);
    return yield* credentialsError(
      "No Aliyun credentials at runtime. Give the function a RAM role, bind the host, or provide AliyunEnvironment",
    );
  });
});

/**
 * The client a binding calls Alibaba Cloud with, for `region` or the ambient
 * region. It uses the first credentials it finds:
 *
 * 1. the {@link FcInvocation} of the current request;
 * 2. while deploying, the deployer's `AliyunEnvironment`;
 * 3. the key {@link Bind} put in the host, exchanged for a session of its role;
 * 4. `ALIBABA_CLOUD_ACCESS_KEY_ID`, `_SECRET` and `ALIBABA_CLOUD_SECURITY_TOKEN`,
 *    which Function Compute sets from the function's role;
 * 5. `AliyunEnvironment`, when the runtime provides one.
 *
 * Each run resolves again. A binding keeps one {@link makeClientResolver} so an
 * assumed session is reused.
 */
export const withClient = <E = never, R = never>(
  region?: Effect.Effect<string | undefined, E, R>,
): Effect.Effect<Client, AliyunCredentialsError | E, R> =>
  Effect.gen(function* () {
    const resolve = yield* makeClientResolver;
    return yield* resolve(region && (yield* region));
  });

/**
 * A sorted copy, by logical ID and then fully qualified name. A binding over
 * several resources labels itself in this order, so the label does not depend
 * on the order the caller listed them.
 */
export const sortResourcesByLogicalId = <R extends { LogicalId: string; FQN?: string }>(
  resources: readonly R[],
): R[] => {
  const compare = (a = "", b = "") => (a < b ? -1 : a > b ? 1 : 0);
  return resources.toSorted((a, b) => compare(a.LogicalId, b.LogicalId) || compare(a.FQN, b.FQN));
};
