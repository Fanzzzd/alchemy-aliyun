import { Effect, Option } from "effect";
import * as Provider from "alchemy/Provider";
import type { ResourceBinding, ResourceClass, ResourceLike } from "alchemy/Resource";
import { createPhysicalName } from "alchemy/PhysicalName";
import { deepEqual, diffBindings, isResolved, type Diff } from "alchemy/Diff";
import { isPropExpr, isResourceExpr } from "alchemy/Output";
import type { Input } from "alchemy/Input";
import type { Stack } from "alchemy/Stack";
import type { Stage } from "alchemy/Stage";
import type { ResourceContext } from "alchemy/ResourceContext";
import { AliyunEnvironment } from "./Environment.js";
import { AliyunNotFoundError } from "./Errors.js";
import { DEFAULT_ALIYUN_REGION, Region } from "./Region.js";

type Context = Stack | Stage | ResourceContext;
export const provider = <R extends ResourceLike>(
  resource: ResourceClass<R>,
  make: (
    client: typeof AliyunEnvironment.Service,
  ) => Provider.ProviderServiceInput<R, Context, Context, never, Context, Context>,
) => Provider.effect(resource, Effect.map(AliyunEnvironment, make));
export const physical = (id: string, instanceId: string, name?: string) =>
  name
    ? Effect.succeed(name)
    : createPhysicalName({ id, instanceId, lowercase: true, maxLength: 63 });
export const optional = <A, E, R>(e: Effect.Effect<A, E | AliyunNotFoundError, R>) =>
  e.pipe(
    Effect.catchIf(
      (err) => err instanceof AliyunNotFoundError,
      () => Effect.succeed(undefined),
    ),
  );
// Alchemy exposes these identifiers through every in-place update. A direct
// reference without an exposed value means the upstream resource is being
// created or replaced. Computed outputs carry no such guarantee.
const parents: Record<string, readonly [type: string, attribute: string]> = {
  vpcId: ["Aliyun.VPC.Vpc", "vpcId"],
  vSwitchId: ["Aliyun.VPC.VSwitch", "vSwitchId"],
  functionName: ["Aliyun.FC.Function", "functionName"],
  domainName: ["Aliyun.DNS.Record", "name"],
  bucket: ["Aliyun.OSS.Bucket", "bucketName"],
  roleName: ["Aliyun.RAM.Role", "roleName"],
  userName: ["Aliyun.RAM.User", "userName"],
  groupName: ["Aliyun.RAM.Group", "groupName"],
  policyName: ["Aliyun.RAM.Policy", "policyName"],
  encryptionKeyId: ["Aliyun.KMS.Key", "keyId"],
  topicName: ["Aliyun.MNS.Topic", "topicName"],
  endpoint: ["Aliyun.MNS.Queue", "endpoint"],
  projectName: ["Aliyun.SLS.Project", "projectName"],
  logstoreName: ["Aliyun.SLS.Logstore", "logstoreName"],
  namespaceName: ["Aliyun.CR.Namespace", "namespaceName"],
};
function newParent(key: PropertyKey, value: unknown) {
  if (!isPropExpr(value) || !isResourceExpr(value.expr) || value.expr.stables !== undefined)
    return false;
  if (typeof key !== "string" || !Object.hasOwn(parents, key)) return false;
  const [type, attribute] = parents[key];
  return value.expr.src.Type === type && value.identifier === attribute;
}
const absent = (value: unknown) =>
  value === undefined || (typeof value === "string" && !value.trim());
const ambientRegion = (client: typeof AliyunEnvironment.Service) =>
  client().pipe(
    Effect.map((c) => c.region),
    Effect.catchTag("AliyunCredentialsError", () =>
      Effect.serviceOption(Region).pipe(
        Effect.map((r) => Option.getOrUndefined(r)?.trim() || DEFAULT_ALIYUN_REGION),
      ),
    ),
  );

/** The region a value declares. RAM is global, so its resources declare none. */
const regionOf = (value: unknown): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, "region") : undefined;
const named = (value: unknown) =>
  typeof value === "string" ? value.trim() || undefined : undefined;

/**
 * Bindings are not part of the props a provider compares, so a "noop" has to be
 * reconsidered when what is bound to the resource changed.
 */
export function withBindings(
  diff: Diff | void,
  { oldBindings, newBindings }: { oldBindings: unknown; newBindings: unknown },
): Diff | void {
  const rows = (value: unknown): ResourceBinding[] => (Array.isArray(value) ? value : []);
  return diff?.action === "noop" &&
    diffBindings(rows(oldBindings), rows(newBindings)).some((b) => b.action !== "noop")
    ? { action: "update" }
    : diff;
}
/**
 * Alibaba Cloud refuses a second resource of the same name. A replacement that keeps
 * the name from the props therefore has to wait until the old resource is gone.
 * `names` are the props that make up the name.
 */
export function makingRoom<P extends object>(
  diff: Diff | void,
  { olds, news }: { olds: P; news: Input<P> },
  names: (keyof P)[],
): Diff | void {
  const kept = [...names, "region" as keyof P].every((name) => {
    const next: unknown = Reflect.get(news, name);
    return isResolved(next) && deepEqual(olds[name], next);
  });
  const given = names.every((name) => !absent(olds[name]));
  return diff?.action === "replace" && kept && given ? { ...diff, deleteFirst: true } : diff;
}
export function replacement<P extends object>(
  {
    client,
    output,
    olds,
    news,
    normalizeIdentity,
    identityDefaults,
  }: {
    identityDefaults?: Partial<P>;
    normalizeIdentity?: (value: string) => string;
    client: typeof AliyunEnvironment.Service;
    output?: object;
    olds: P;
    news: Input<P>;
  },
  keys: (keyof P)[],
): Effect.Effect<Diff | void> {
  return Effect.gen(function* () {
    // State records the region used at creation. The active profile can change
    // without any change to props, even when both region fields are omitted.
    const oldRegion = named(regionOf(output)) ?? named(regionOf(olds));
    const raw = regionOf(news);
    const nextRegion = typeof raw === "string" ? named(raw) : raw;
    if (isResolved(nextRegion) && (output === undefined || "region" in output)) {
      const ambient =
        oldRegion === undefined || nextRegion === undefined
          ? yield* ambientRegion(client)
          : undefined;
      if ((oldRegion ?? ambient) !== (nextRegion ?? ambient))
        return { action: "replace" } satisfies Diff;
    }
    // A fixed default takes precedence over the live value. Only an inferred
    // identity (such as a physical name) follows the deployed resource.
    const identity = (key: keyof P, value: unknown): unknown => {
      if (identityDefaults && Object.hasOwn(identityDefaults, key)) {
        if (absent(value)) return identityDefaults[key];
        return typeof value === "string" ? value.trim() : value;
      }
      if (absent(value) && output && Object.hasOwn(output, key)) value = Reflect.get(output, key);
      return normalizeIdentity && typeof value === "string" ? normalizeIdentity(value) : value;
    };
    for (const key of keys) {
      const next: unknown = Reflect.get(news, key);
      const changed = isResolved(next)
        ? !deepEqual(identity(key, olds[key]), identity(key, next))
        : newParent(key, next);
      if (changed) return { action: "replace" } satisfies Diff;
    }

    // Alchemy otherwise compares the raw inputs and schedules an update for
    // equivalent declarations (for example an omitted vs explicit default).
    if (output && isResolved<P>(news)) {
      const compared = new Set<PropertyKey>(["region", ...keys]);
      const remaining = (p: P) =>
        Object.fromEntries(Object.entries(p).filter(([key]) => !compared.has(key)));
      if (deepEqual(remaining(olds), remaining(news))) return { action: "noop" } satisfies Diff;
    }
  });
}
