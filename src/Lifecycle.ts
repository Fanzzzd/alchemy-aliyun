import { Effect, Option } from "effect";
import * as Provider from "alchemy/Provider";
import type { ResourceClass, ResourceLike } from "alchemy/Resource";
import { createPhysicalName } from "alchemy/PhysicalName";
import { isResolved, deepEqual, type Diff } from "alchemy/Diff";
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
function newParent(key: PropertyKey, value: unknown) {
  if (!isPropExpr(value) || !isResourceExpr(value.expr) || value.expr.stables !== undefined)
    return false;
  const source = value.expr.src.Type;
  return (
    (key === "vpcId" && source === "Aliyun.VPC.Vpc" && value.identifier === "vpcId") ||
    (key === "vSwitchId" && source === "Aliyun.VPC.VSwitch" && value.identifier === "vSwitchId") ||
    (key === "functionName" &&
      source === "Aliyun.FC.Function" &&
      value.identifier === "functionName") ||
    (key === "domainName" && source === "Aliyun.DNS.Record" && value.identifier === "name")
  );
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

export function replacement<P extends { region?: string }>(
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
    output?: { region: string };
    olds: P;
    news: Input<P>;
  },
  keys: (keyof P)[],
): Effect.Effect<Diff | void> {
  return Effect.gen(function* () {
    // State records the region used at creation. The active profile can change
    // without any change to props, even when both region fields are omitted.
    const oldRegion = output?.region?.trim() || olds.region?.trim() || undefined;
    const raw: unknown = Reflect.get(news, "region");
    const nextRegion = typeof raw === "string" ? raw.trim() || undefined : raw;
    if (isResolved(nextRegion)) {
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
