import { Unowned } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved, type Diff } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { z } from "zod";
import { acsArn, fcArn, parseAcsArn, ramArn } from "../Arn.js";
import { checked, invalid } from "../Errors.js";
import {
  permissionNames,
  policyNameFor,
  removeAllPermissions,
  removePermissions,
  rolePending,
  withPermissions,
  type FunctionPermissions,
  type ManagedRole,
} from "../FC/permissions.js";
import { ifItFits, makingRoom, optional, physical, provider, replacement } from "../Lifecycle.js";
import { readBack, whilePropagating } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";
import { getRole } from "../RAM/api.js";
import type { AliyunRegion } from "../Region.js";

/** Something that happens to an object, such as `oss:ObjectRemoved:DeleteObject`. */
export type BucketEvent = `oss:Object${string}:${string}`;
export interface BucketEventSourceProps {
  /** An `OSS.Bucket`, or the name of another one. Changing it replaces the event source. */
  bucket: { bucketName: string; region?: string };
  /**
   * An `FC.Function`, or the name of another one. It is in the region of the bucket. Changing
   * it replaces the event source.
   */
  function: { functionName: string; region?: string; arn?: string };
  /** @default ["oss:ObjectCreated:*"] */
  events?: [BucketEvent, ...BucketEvent[]];
  /** Only objects whose key starts with this. */
  prefix?: string;
  /** Only objects whose key ends with this. */
  suffix?: string;
  /** The version or alias of the function that gets the events. @default "LATEST" */
  qualifier?: string;
  /** Changing it replaces the event source. */
  triggerName?: string;
  /** @default the region of the function */
  region?: AliyunRegion;
}
export interface BucketEventSourceAttributes {
  bucketName: string;
  functionName: string;
  /** The trigger of the function that takes the events. */
  triggerName: string;
  /** Missing while a deployment has created nothing but the role. */
  triggerId?: string;
  region: string;
  qualifier: string;
  /** The role that Object Storage Service takes on, and its policy. */
  permissions: FunctionPermissions;
}
/**
 * Call a function when something happens to the objects of a bucket:
 *
 * ```ts
 * yield* Aliyun.OSS.BucketEventSource("Uploads", {
 *   bucket,
 *   function: resizer,
 *   events: ["oss:ObjectCreated:PutObject"],
 *   prefix: "uploads/",
 * });
 * ```
 *
 * It also creates the RAM role that Object Storage Service takes on for that. The role can do
 * nothing but `fc:InvokeFunction` on this one function, and goes with the event source.
 *
 * Two event sources of a bucket must not match the same object. A function that writes to its
 * own bucket needs a `prefix` that its own objects do not have, because it calls itself forever
 * otherwise.
 */
export type BucketEventSource = Resource<
  "Aliyun.OSS.BucketEventSource",
  BucketEventSourceProps,
  BucketEventSourceAttributes
>;
export const BucketEventSource = Resource<BucketEventSource>("Aliyun.OSS.BucketEventSource");

const ROLE: ManagedRole = {
  service: "oss.aliyuncs.com",
  description: "Created by Alchemy for the events of one Object Storage Service bucket",
};
const DEFAULT_EVENTS: [BucketEvent, ...BucketEvent[]] = ["oss:ObjectCreated:*"];
const triggerSchema = z.object({
  triggerId: z.string(),
  triggerType: z.string(),
  sourceArn: z.string().nullish(),
  invocationRole: z.string().nullish(),
  qualifier: z.string().nullish(),
});
const path = (functionName: string, triggerName?: string) =>
  `/functions/${functionName}/triggers${triggerName ? "/" + triggerName : ""}`;
const get = (c: Client, functionName: string, triggerName: string) =>
  optional(c.fc("GetTrigger", "GET", path(functionName, triggerName), undefined, triggerSchema));
/** RAM does not tell upper from lower case in the name of a role. */
const isSame = (a: string | null | undefined, b: string) => a?.toLowerCase() === b.toLowerCase();

/** Object Storage Service writes the region of a bucket without its usual prefix. */
const sourceArnOf = (c: Client, bucketName: string) =>
  Effect.map(c.accountId, (accountId) =>
    acsArn({ service: "oss", region: c.region, accountId, resource: bucketName }),
  );
/**
 * Whether a trigger is the one of this event source, and not another one of the same name. It
 * has to be for the same bucket. The ID that state recorded decides, because another trigger can
 * have the same role. Only the trigger of a create that failed halfway is known by its role,
 * whose name is unique.
 */
const isOwn = (
  live: z.infer<typeof triggerSchema>,
  expected: { sourceArn: string; roleArn: string; triggerId: string | undefined },
) =>
  live.triggerType === "oss" &&
  live.sourceArn === expected.sourceArn &&
  (expected.triggerId === undefined
    ? isSame(live.invocationRole, expected.roleArn)
    : live.triggerId === expected.triggerId);
/** The trigger that state recorded, if it is still there. */
const recorded = Effect.fn(function* (c: Client, output: BucketEventSourceAttributes) {
  const live = yield* get(c, output.functionName, output.triggerName);
  const sourceArn = yield* sourceArnOf(c, output.bucketName);
  const { triggerId, permissions } = output;
  return live && isOwn(live, { sourceArn, triggerId, roleArn: permissions.roleArn })
    ? live
    : undefined;
});

/** The props that say what the event source is, whether they have values yet or not. */
interface Identity {
  region?: string;
  bucketName: string;
  functionName: string;
  triggerName?: string;
}
const identityOf = (props: Input<BucketEventSourceProps>) => {
  const read = (from: unknown, key: string): unknown =>
    (typeof from === "object" && from !== null) || typeof from === "function"
      ? Reflect.get(from, key)
      : undefined;
  const fn = read(props, "function");
  return {
    region: read(props, "region") ?? read(fn, "region"),
    bucketName: read(read(props, "bucket"), "bucketName"),
    functionName: read(fn, "functionName"),
    triggerName: read(props, "triggerName"),
  };
};
const settingsOf = ({
  events = DEFAULT_EVENTS,
  prefix = "",
  suffix = "",
  qualifier = "LATEST",
}: BucketEventSourceProps) => ({ events: [...new Set(events)].sort(), prefix, suffix, qualifier });

/** Everything that has a name, checked before the first request that changes something. */
const planOf = Effect.fn(function* (
  c: Client,
  id: string,
  instanceId: string,
  props: BucketEventSourceProps,
) {
  const { bucketName, region: bucketRegion } = props.bucket;
  const { functionName, region: functionRegion, arn } = props.function;
  if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucketName))
    return yield* invalid(`Invalid bucket name ${JSON.stringify(bucketName)}`);
  if (!/^[a-zA-Z_][\w-]{0,127}$/.test(functionName))
    return yield* invalid(`Invalid function name ${JSON.stringify(functionName)}`);
  for (const region of [bucketRegion, functionRegion])
    if (region && region !== c.region)
      return yield* invalid(
        `The bucket ${bucketName} and the function ${functionName} have to be in ${c.region} together`,
      );
  const accountId = yield* c.accountId;
  const functionArn = fcArn(c.region, accountId, "functions/" + functionName);
  if (arn !== undefined && arn !== functionArn) {
    yield* checked(() => parseAcsArn(arn));
    return yield* invalid(`The function ${functionName} is ${functionArn} and not ${arn}`);
  }
  const triggerName = yield* physical(id, instanceId, props.triggerName);
  if (!/^[a-zA-Z_][\w-]{0,127}$/.test(triggerName))
    return yield* invalid(`Invalid trigger name ${JSON.stringify(triggerName)}`);
  const names = yield* permissionNames(id, instanceId);
  const statements = [
    { Effect: "Allow" as const, Action: ["fc:InvokeFunction"], Resource: [functionArn] },
  ];
  const permissions: FunctionPermissions = {
    roleName: names.managedRole,
    roleArn: ramArn(accountId, "role/" + names.managedRole),
    policyName: yield* policyNameFor(names, names.managedRole, statements),
    managedRole: true,
  };
  return {
    names,
    statements,
    sourceArn: yield* sourceArnOf(c, bucketName),
    attributes: { bucketName, functionName, triggerName, region: c.region, permissions },
  };
});

export const bucketEventSourceProvider = provider(BucketEventSource, (client) => {
  const connectTo = (props: BucketEventSourceProps) =>
    client(props.region ?? props.function.region);
  return {
    stables: ["bucketName", "functionName", "triggerName", "region"],
    diff: ({ olds, news, output }) =>
      Effect.gen(function* () {
        const change = {
          client,
          output,
          olds: identityOf(olds) as Identity,
          news: identityOf(news) as Input<Identity>,
        };
        const diff = yield* replacement<Identity>(change, [
          "bucketName",
          "functionName",
          "triggerName",
        ]);
        if (diff?.action === "replace") {
          // Neither a function nor a bucket takes the new one while the old one is there.
          const named = yield* makingRoom(diff, change, ["functionName", "triggerName"]);
          return yield* makingRoom(named, change, ["bucketName"]);
        }
        if (!output?.triggerId || !isResolved<BucketEventSourceProps>(news)) return;
        const same = deepEqual(settingsOf(olds), settingsOf(news));
        return { action: same ? "noop" : "update" } satisfies Diff;
      }),
    read: ({ id, instanceId, olds, output }) =>
      Effect.gen(function* () {
        if (output) {
          const live = yield* recorded(yield* client(output.region), output);
          return live && { ...output, triggerId: live.triggerId };
        }
        if (!olds?.bucket?.bucketName || !olds.function?.functionName) return;
        const c = yield* connectTo(olds);
        const plan = yield* ifItFits(planOf(c, id, instanceId, olds));
        if (!plan) return;
        const { attributes, sourceArn } = plan;
        const { functionName, triggerName, permissions } = attributes;
        const live = yield* get(c, functionName, triggerName);
        const qualifier = live?.qualifier ?? "LATEST";
        const found = { ...attributes, triggerId: live?.triggerId, qualifier };
        const { roleArn } = permissions;
        if (live && isOwn(live, { sourceArn, roleArn, triggerId: undefined })) return found;
        if (live?.triggerType === "oss" && live.sourceArn === sourceArn) return Unowned(found);
        // A create that failed halfway can leave the role, which then goes with this. Another
        // trigger of the same name is none of its business.
        const role = yield* getRole(c, permissions.roleName);
        return role && { ...attributes, qualifier };
      }),
    reconcile: ({ id, instanceId, news, output }) =>
      Effect.gen(function* () {
        const { events, prefix, suffix, qualifier } = settingsOf(news);
        if (!events.length || !events.every((event) => /^oss:Object\w+:(?:\w+|\*)$/.test(event)))
          return yield* invalid(
            'The events of a bucket look like "oss:ObjectCreated:*" or "oss:ObjectRemoved:DeleteObject"',
          );
        const c = yield* connectTo(news);
        const { attributes, names, sourceArn, statements } = yield* planOf(c, id, instanceId, {
          ...news,
          // Taking the name out of the props does not rename the trigger.
          triggerName: news.triggerName || output?.triggerName,
        });
        const { functionName, triggerName, permissions } = attributes;
        const read = get(c, functionName, triggerName);
        const live = yield* read;
        const { roleArn } = permissions;
        if (live && !isOwn(live, { sourceArn, roleArn, triggerId: output?.triggerId }))
          return yield* invalid(
            `The function ${functionName} already has another trigger with the name ${triggerName}`,
          );
        const payload = {
          description: "Created by Alchemy",
          qualifier,
          invocationRole: roleArn,
          triggerConfig: JSON.stringify({
            events,
            filter: { key: { prefix, suffix } },
          }),
        };
        const trigger = yield* withPermissions(c, {
          next: permissions,
          statements,
          role: ROLE,
          write: whilePropagating(
            c,
            live
              ? c.fc("UpdateTrigger", "PUT", path(functionName, triggerName), payload, z.unknown())
              : c.fc(
                  "CreateTrigger",
                  "POST",
                  path(functionName),
                  { ...payload, triggerName, triggerType: "oss", sourceArn },
                  z.unknown(),
                ),
            rolePending(!isSame(live?.invocationRole, roleArn)),
          ),
          settle: readBack(
            c,
            "FC trigger " + triggerName,
            read,
            (row) =>
              isSame(row.invocationRole, roleArn) &&
              isOwn(row, { sourceArn, roleArn, triggerId: live?.triggerId }),
          ),
          // A trigger that is not there yet may still come, and then needs the role.
          keptOldRole: read.pipe(
            Effect.map((row) => !!row && !isSame(row.invocationRole, roleArn)),
          ),
        });
        yield* removePermissions(c, names, { old: output?.permissions, keep: permissions });
        return { ...attributes, triggerId: trigger.triggerId, qualifier };
      }),
    delete: ({ id, instanceId, output }) =>
      Effect.gen(function* () {
        const c = yield* client(output.region);
        const { functionName, triggerName, permissions } = output;
        const live = yield* get(c, functionName, triggerName);
        const sourceArn = yield* sourceArnOf(c, output.bucketName);
        const own =
          live !== undefined &&
          isOwn(live, { sourceArn, triggerId: output.triggerId, roleArn: permissions.roleArn });
        if (own)
          yield* optional(
            c.fc(
              "DeleteTrigger",
              "DELETE",
              path(functionName, triggerName),
              undefined,
              z.unknown(),
            ),
          );
        const names = yield* permissionNames(id, instanceId);
        // Another trigger took this name and still runs with this role. Keep the role and its
        // policy so that trigger can keep calling the function.
        if (live && !own && isSame(live.invocationRole, permissions.roleArn)) {
          yield* Effect.logWarning(
            `Kept RAM role ${permissions.roleName}, because another trigger (${triggerName}) still uses it`,
          );
          yield* removePermissions(c, names, {
            old: permissions,
            keep: permissions,
            roles: [names.managedRole],
          });
          return;
        }
        yield* removeAllPermissions(c, names, { old: permissions, roles: [names.managedRole] });
      }),
  };
});
