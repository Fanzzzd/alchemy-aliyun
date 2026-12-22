import { Effect, Option } from "effect";
import { Unowned } from "alchemy/AdoptPolicy";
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
import { AliyunNotFoundError, AliyunValidationError, invalid } from "./Errors.js";
import { DEFAULT_ALIYUN_REGION, Region } from "./Region.js";

type Context = Stack | Stage | ResourceContext;
type Service<R extends ResourceLike> = Provider.ProviderServiceInput<
  R,
  Context,
  Context,
  never,
  Context,
  Context
>;
/**
 * What the last `read` of a new resource found and marked as somebody else's, by the instance
 * that asked. Alchemy only goes on from there if the user approved the adoption.
 */
const offers = new Map<string, object>();
const remembersOffers = <R extends ResourceLike>(service: Service<R>): Service<R> => {
  const { read } = service;
  if (!read) return service;
  return {
    ...service,
    read: (input) =>
      Effect.suspend(() => {
        if (!input.output) offers.delete(input.instanceId);
        return read(input);
      }).pipe(
        Effect.tap((found) =>
          Effect.sync(() => {
            if (found && !input.output && Unowned.is(found)) offers.set(input.instanceId, found);
          }),
        ),
      ),
  };
};
export const provider = <R extends ResourceLike>(
  resource: ResourceClass<R>,
  make: (client: typeof AliyunEnvironment.Service) => Service<R>,
) =>
  Provider.effect(
    resource,
    Effect.map(AliyunEnvironment, (client) => remembersOffers(make(client))),
  );
/**
 * A reconciliation that has no attributes to go by calls this before it touches a resource it
 * found and cannot prove to be its own. `read` may have run long before that, so whatever
 * appeared since is somebody else's. The one resource that passes is the one `read` offered
 * and the user approved. Alchemy hands that on as `output`, except to a replacement that waits
 * until the old resource is gone.
 */
export const approved = (what: string, instanceId: string, key: string, id: string | undefined) =>
  Effect.suspend(() => {
    const offer = offers.get(instanceId);
    return id === undefined || (offer && Reflect.get(offer, key) === id)
      ? Effect.void
      : Effect.fail(
          invalid(
            `The ${what} ${id} is already there, and this resource did not create it. Deploy again with --adopt to take it over`,
          ),
        );
  });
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
/**
 * What a resource takes over. One that does not fit counts as none here, because a `read` that
 * fails on it would do so again on every later deployment, and on a destroy. The reconciliation
 * runs the same check without this, and says what the problem is.
 */
export const ifItFits = <A, E, R>(adoption: Effect.Effect<A, E | AliyunValidationError, R>) =>
  adoption.pipe(
    Effect.catchIf(
      (err) => err instanceof AliyunValidationError,
      () => Effect.succeed(undefined),
    ),
  );
/**
 * A resource that state knows. An update that does not find it says so at once, because
 * waiting for it is of no use and a new one would have another ID.
 */
export const stillThere = <A, E>(what: string, read: Effect.Effect<A | undefined, E>) =>
  optional(read).pipe(
    Effect.flatMap((value) =>
      value === undefined
        ? Effect.fail(invalid(`The ${what} does not exist any more`))
        : Effect.succeed(value),
    ),
  );
// Alchemy exposes these identifiers through every in-place update. A direct
// reference without an exposed value means the upstream resource is being
// created or replaced. Computed outputs carry no such guarantee.
const parents: Record<string, readonly [type: string, attribute: string]> = {
  vpcId: ["Aliyun.VPC.Vpc", "vpcId"],
  vSwitchId: ["Aliyun.VPC.VSwitch", "vSwitchId"],
  sourceVSwitchId: ["Aliyun.VPC.VSwitch", "vSwitchId"],
  snatTableId: ["Aliyun.VPC.NatGateway", "snatTableId"],
  routeTableId: ["Aliyun.VPC.RouteTable", "routeTableId"],
  nextHopId: ["Aliyun.VPC.NatGateway", "natGatewayId"],
  allocationIds: ["Aliyun.VPC.Eip", "allocationId"],
  vSwitchIds: ["Aliyun.VPC.VSwitch", "vSwitchId"],
  functionName: ["Aliyun.FC.Function", "functionName"],
  domainName: ["Aliyun.DNS.Record", "name"],
  zone: ["Aliyun.DNS.Domain", "domainName"],
  bucket: ["Aliyun.OSS.Bucket", "bucketName"],
  bucketName: ["Aliyun.OSS.Bucket", "bucketName"],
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
/**
 * Whether a list of things that can only be in one place keeps one of them. The replacement
 * of what they are in then has to wait until the old one lets go of them. `key` is the prop.
 */
export const sharing = (key: string, olds: readonly unknown[], news: unknown) =>
  olds.length > 0 &&
  (Array.isArray(news)
    ? news.some((item) => (isResolved(item) ? olds.includes(item) : !newParent(key, item)))
    : !isResolved(news));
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
interface Change<P extends object> {
  client: typeof AliyunEnvironment.Service;
  output?: object;
  olds: P;
  news: Input<P>;
}
/**
 * Whether a resource stays in its region, or `undefined` until that is known. State
 * records the region used at creation. The active profile can change without any change
 * to props, even when both region fields are omitted.
 */
const sameRegion = Effect.fn(function* ({ client, output, olds, news }: Change<object>) {
  const raw = regionOf(news);
  const nextRegion = typeof raw === "string" ? named(raw) : raw;
  if (!isResolved(nextRegion)) return undefined;
  if (output !== undefined && !("region" in output)) return true;
  const oldRegion = named(regionOf(output)) ?? named(regionOf(olds));
  const ambient =
    oldRegion === undefined || nextRegion === undefined ? yield* ambientRegion(client) : undefined;
  return (oldRegion ?? ambient) === (nextRegion ?? ambient);
});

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
 * Alibaba Cloud refuses a second resource of the same name. A replacement that keeps the
 * name therefore has to wait until the old resource is gone. Otherwise the new one would
 * take over the old one, which is deleted afterwards. `names` are the props that make up
 * the name. What counts is where the old resource is and what it is called, and not
 * whether the props say so. Without any `names` only the region decides.
 */
export const makingRoom = Effect.fn(function* <P extends object>(
  diff: Diff | void,
  change: Change<P>,
  names: (keyof P)[],
): Effect.fn.Return<Diff | void> {
  if (diff?.action !== "replace") return diff;
  const { output, olds, news } = change;
  for (const name of names) {
    const next: unknown = Reflect.get(news, name);
    // A name that is not known yet can turn out to be the old one.
    if (!isResolved(next)) continue;
    // Without a name in its props the new resource gets a name of its own.
    const old: unknown = (output && Reflect.get(output, name)) ?? olds[name];
    if (absent(next) || !deepEqual(old, next)) return diff;
  }
  return (yield* sameRegion(change)) === false ? diff : { ...diff, deleteFirst: true };
});
export function replacement<P extends object>(
  {
    client,
    output,
    olds,
    news,
    normalizeIdentity,
    identityDefaults,
  }: Change<P> & {
    identityDefaults?: Partial<P>;
    normalizeIdentity?: (value: string) => string;
  },
  keys: (keyof P)[],
): Effect.Effect<Diff | void> {
  return Effect.gen(function* () {
    if ((yield* sameRegion({ client, output, olds, news })) === false)
      return { action: "replace" } satisfies Diff;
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
