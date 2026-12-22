import { Unowned } from "alchemy/AdoptPolicy";
import { Resource } from "alchemy/Resource";
import { randomUUID } from "node:crypto";
import { Effect, Redacted } from "effect";
import { z } from "zod";
import { kvstoreArn } from "../Arn.js";
import { AliyunApiError, invalid, isRejection, poll, type AliyunError } from "../Errors.js";
import {
  approved,
  ifItFits,
  optional,
  physical,
  provider,
  replacement,
  stillThere,
} from "../Lifecycle.js";
import { isOwnedBy, ownedBy, tagged } from "../OwnerTag.js";
import { findInPages } from "../Pagination.js";
import { whilePropagating } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";
import { encode } from "../Protocol/common.js";
import type { AliyunRegion } from "../Region.js";

export interface InstanceProps {
  region?: AliyunRegion;
  name?: string;
  /** The network of the instance. It has no public address. Changing it replaces the instance. */
  vpcId: string;
  vSwitchId: string;
  /** The zone of the switch. */
  zoneId: string;
  /** A zone for the replica, in another data center. */
  secondaryZoneId?: string;
  /** The size, such as `redis.shard.small.2.ce`. It can change in place. */
  instanceClass: string;
  /** Changing it replaces the instance. @default "7.0" */
  engineVersion?: "5.0" | "6.0" | "7.0" | "8.1";
  /**
   * Whether a replica takes over when the primary fails. A classic instance calls the two
   * `double` and `single`. Changing it replaces the instance. @default "MASTER_SLAVE"
   */
  nodeType?: "MASTER_SLAVE" | "STAND_ALONE" | "double" | "single";
  /** More than one makes a cluster. It can change in place. */
  shardCount?: number;
  /** Changing it replaces the instance. @default 6379 */
  port?: number;
  /**
   * The password of the default account: 8 to 32 characters with three of upper case, lower
   * case, digits and `!@#$%^&*()_+-=`.
   */
  password: Redacted.Redacted<string>;
  /** The IPv4 addresses and ranges that may connect. Every address at once is refused. */
  securityIps: [string, ...string[]];
  /**
   * Encrypt connections with TLS. A client then needs the root certificate of ApsaraDB, which
   * the console offers for download. @default { enabled: false }
   */
  ssl?: { enabled: boolean };
  /** Keep the instance until a deployment sets this to `false`. @default true */
  deletionProtection?: boolean;
  /**
   * Change the size even when Alibaba Cloud advises against it, for example because a memory
   * check fails. @default false
   */
  forceUpgrade?: boolean;
  /** The ID of an instance to take over. It also needs `--adopt`. */
  adoptId?: string;
}
export interface InstanceAttributes {
  instanceId: string;
  /** `acs:kvstore:<region>:<account>:instance/<id>`, for policies. */
  arn: string;
  /** The name of the instance inside its VPC. */
  host: string;
  port: number;
  /** `redis://` with the password, or `rediss://` when TLS is on. */
  connectionString: Redacted.Redacted<string>;
  region: string;
  name: string;
  vpcId: string;
  vSwitchId: string;
  zoneId: string;
  engineVersion: string;
  instanceClass: string;
  shardCount: number;
  sslEnabled: boolean;
  deletionProtection: boolean;
  status: string;
}
/**
 * A Redis-compatible Tair instance, billed by use and only reachable from its VPC:
 *
 * ```ts
 * const cache = yield* Aliyun.KVStore.Instance("Cache", {
 *   vpcId: vpc.vpcId,
 *   vSwitchId: vswitch.vSwitchId,
 *   zoneId: "cn-hongkong-b",
 *   instanceClass: "redis.shard.small.2.ce",
 *   password: yield* Config.redacted("CACHE_PASSWORD"),
 *   securityIps: ["10.0.0.0/16"],
 * });
 * ```
 *
 * Replacing or deleting an instance loses its data, and needs a deployment with
 * `deletionProtection: false` first.
 */
export type Instance = Resource<"Aliyun.KVStore.Instance", InstanceProps, InstanceAttributes>;
export const Instance = Resource<Instance>("Aliyun.KVStore.Instance");

const identityDefaults = {
  engineVersion: "7.0",
  nodeType: "MASTER_SLAVE",
  port: 6379,
} satisfies Pick<InstanceProps, "engineVersion" | "nodeType" | "port">;
/** Building or resizing an instance copies its data, which takes longer than other changes. */
const MINUTES = 45;
const PAGE_SIZE = 50;
const text = z
  .string()
  .nullish()
  .transform((value) => value ?? "");
const listed = z.object({
  TotalCount: z.number(),
  Instances: z.object({
    KVStoreInstance: z.array(
      z.object({ InstanceId: z.string(), InstanceStatus: z.string(), Tags: tagged.nullish() }),
    ),
  }),
});
const attributes = z.object({
  Instances: z.object({
    DBInstanceAttribute: z.array(
      z.object({
        InstanceId: z.string(),
        InstanceName: text,
        InstanceStatus: z.string(),
        ConnectionDomain: text,
        Port: z.coerce.number().nullish(),
        VpcId: text,
        VSwitchId: text,
        ZoneId: text,
        Engine: text,
        EngineVersion: text,
        InstanceClass: text,
        RealInstanceClass: text,
        ShardCount: z.coerce.number().nullish(),
        ChargeType: text,
        IsOrderCompleted: z.boolean().nullish(),
        InstanceReleaseProtection: z.boolean().nullish(),
      }),
    ),
  }),
});
type Row = z.infer<typeof attributes>["Instances"]["DBInstanceAttribute"][number];
/** What is left of a deleted instance for a while. */
const isGone = ({ InstanceStatus }: { InstanceStatus: string }) => InstanceStatus === "Released";
const describe = Effect.fn(function* (c: Client, id: string) {
  const answer = yield* optional(
    c.rpc("kvstore", "DescribeInstanceAttribute", { InstanceId: id }, attributes),
  );
  return answer?.Instances.DBInstanceAttribute.find((row) => row.InstanceId === id && !isGone(row));
});
const built = (c: Client, id: string) =>
  poll(
    "KVStore provisioning",
    describe(c, id),
    (row) => !row || (row.InstanceStatus !== "Creating" && row.ConnectionDomain !== ""),
    MINUTES,
  );
/** The instance of a create that failed halfway, which state does not know yet. */
const findOwn = (c: Client, instanceId: string) =>
  findInPages(
    "DescribeInstances",
    PAGE_SIZE,
    (page) =>
      c.rpc(
        "kvstore",
        "DescribeInstances",
        { RegionId: c.region, ...ownedBy(instanceId), ...page },
        listed,
      ),
    (page) => page.Instances.KVStoreInstance,
    (row) => isOwnedBy(instanceId)(row) && !isGone(row),
  );
/** Whether TLS is on. Versions and classes without it answer with one of these codes. */
const tls = (c: Client, id: string) =>
  c
    .rpc(
      "kvstore",
      "DescribeInstanceSSL",
      { InstanceId: id },
      z.object({ SSLEnabled: z.string().nullish() }),
    )
    .pipe(
      Effect.map(({ SSLEnabled }) => SSLEnabled === "Enable"),
      Effect.catchIf(
        (error) =>
          error instanceof AliyunApiError &&
          isRejection(error) &&
          /^(?:IncorrectEngineVersion|InvalidRedisVersionPattern|EnabledSSLNotSupport)$/.test(
            error.code,
          ),
        () => Effect.succeed(false),
      ),
    );
/** The group that a new instance has. Others belong to whoever made them. */
const GROUP = "default";
const allowlist = (c: Client, id: string) =>
  c
    .rpc(
      "kvstore",
      "DescribeSecurityIps",
      { InstanceId: id },
      z.object({
        SecurityIpGroups: z.object({
          SecurityIpGroup: z.array(z.object({ SecurityIpGroupName: text, SecurityIpList: text })),
        }),
      }),
    )
    .pipe(
      Effect.map(
        ({ SecurityIpGroups }) =>
          SecurityIpGroups.SecurityIpGroup.find((group) => group.SecurityIpGroupName === GROUP)
            ?.SecurityIpList ?? "",
      ),
    );
const sorted = (ips: readonly string[]) => [...new Set(ips.map((ip) => ip.trim()))].sort();
/** Whether a refusal only means that the instance still works on another change. */
const isBusy = (error: AliyunError) =>
  isRejection(error) &&
  "code" in error &&
  /^(?:Task\.Conflict|TaskHasExist|TaskExists|LockTimeout|IncorrectDBInstanceState)$/.test(
    error.code,
  );
const whenFree = <A, R>(c: Client, change: Effect.Effect<A, AliyunError, R>) =>
  whilePropagating(c, change, isBusy);

const urlOf = (secure: boolean, password: string, host: string, port: number) =>
  `${secure ? "rediss" : "redis"}://:${encode(password)}@${host}:${port}`;
/** The password that the last complete deployment gave the instance. */
const passwordIn = ({ connectionString }: InstanceAttributes) =>
  decodeURIComponent(new URL(Redacted.value(connectionString)).password);
const attributesOf = Effect.fn(function* (
  c: Client,
  row: Row,
  secure: boolean,
  password: string,
): Effect.fn.Return<InstanceAttributes, AliyunError> {
  const host = row.ConnectionDomain;
  if (!/^[a-zA-Z0-9.-]+$/.test(host)) return yield* invalid("Missing KVStore VPC endpoint");
  const port = row.Port ?? identityDefaults.port;
  return {
    instanceId: row.InstanceId,
    arn: kvstoreArn(c.region, yield* c.accountId, "instance/" + row.InstanceId),
    host,
    port,
    connectionString: Redacted.make(urlOf(secure, password, host, port)),
    region: c.region,
    name: row.InstanceName,
    vpcId: row.VpcId,
    vSwitchId: row.VSwitchId,
    zoneId: row.ZoneId,
    engineVersion: row.EngineVersion,
    instanceClass: row.InstanceClass,
    shardCount: row.ShardCount ?? 1,
    sslEnabled: secure,
    deletionProtection: row.InstanceReleaseProtection === true,
    status: row.InstanceStatus,
  };
});

const isPassword = (value: string) =>
  /^[A-Za-z0-9!@#$%^&*()_+=-]{8,32}$/.test(value) &&
  [/[A-Z]/, /[a-z]/, /[0-9]/, /[^A-Za-z0-9]/].filter((kind) => kind.test(value)).length >= 3;
const isRange = (value: string) =>
  z.ipv4().safeParse(value).success ||
  (z.cidrv4().safeParse(value).success && !value.endsWith("/0"));
/** What is wrong with the props, before anything is created with them. */
function problemOf(props: InstanceProps, name: string) {
  if (!isPassword(Redacted.value(props.password)))
    return "The password of a KVStore instance has 8 to 32 characters, with three of upper case, lower case, digits and !@#$%^&*()_+-=";
  if (!props.securityIps.length || !sorted(props.securityIps).every(isRange))
    return "The securityIps of a KVStore instance are IPv4 addresses or ranges, and not every address";
  if (!/^[A-Za-z\u4e00-\u9fff][^@/:="<>{}[\]\s]{1,79}$/.test(name))
    return "The name of a KVStore instance has 2 to 80 characters and starts with a letter";
  const { shardCount, port } = props;
  if (shardCount !== undefined && !(Number.isInteger(shardCount) && shardCount >= 1))
    return "The shardCount of a KVStore instance is a positive whole number";
  if (port !== undefined && !(Number.isInteger(port) && port >= 1 && port <= 65535))
    return "The port of a KVStore instance is a whole number from 1 to 65535";
}
/** Only a literal `false` lifts the protection. */
const isProtected = (olds: Pick<InstanceProps, "deletionProtection">, live?: InstanceAttributes) =>
  olds.deletionProtection !== false || live?.deletionProtection === true;
const refusal = (what: string) =>
  invalid(
    `KVStore deletion protection is enabled. Deploy deletionProtection: false before ${what} this instance, which loses its data.`,
  );

/** The instance to take over, if there is to be one. */
const adoptable = Effect.fn(function* (c: Client, props: InstanceProps) {
  if (!props.adoptId) return;
  const row = yield* describe(c, props.adoptId);
  if (row?.VpcId !== props.vpcId || row.VSwitchId !== props.vSwitchId)
    return yield* invalid(
      "The adopted KVStore instance must exist in the requested VPC and switch",
    );
  if (row.EngineVersion !== (props.engineVersion ?? identityDefaults.engineVersion))
    return yield* invalid(
      `The KVStore instance ${props.adoptId} has the engineVersion ${row.EngineVersion}, which cannot change`,
    );
  if (row.ChargeType === "PrePaid")
    return yield* invalid(
      `The KVStore instance ${props.adoptId} is a subscription, which cannot be deleted`,
    );
  return row;
});

export const instanceProvider = provider(Instance, (client) => ({
  stables: ["instanceId", "arn", "region", "vpcId", "vSwitchId", "zoneId", "engineVersion", "port"],
  diff: ({ olds, news, output }) =>
    replacement<InstanceProps>({ client, olds, news, output, identityDefaults }, [
      "vpcId",
      "vSwitchId",
      "zoneId",
      "secondaryZoneId",
      "engineVersion",
      "nodeType",
      "port",
      "adoptId",
    ]).pipe(
      Effect.flatMap((diff) =>
        diff?.action === "replace" && isProtected(olds, output)
          ? Effect.fail(refusal("replacing"))
          : Effect.succeed(diff),
      ),
    ),
  read: ({ olds, output, instanceId }) =>
    Effect.gen(function* () {
      const c = yield* client(output?.region ?? olds?.region);
      const attributesNow = Effect.fn(function* (row: Row, password: string) {
        return yield* attributesOf(c, row, yield* tls(c, row.InstanceId), password);
      });
      if (output) {
        const live = yield* describe(c, output.instanceId);
        return live && (yield* attributesNow(live, passwordIn(output)));
      }
      if (!olds) return;
      const password = Redacted.value(olds.password);
      const own = yield* findOwn(c, instanceId);
      if (own) {
        // One that is still being built has no address yet.
        const live = yield* built(c, own.InstanceId);
        return live && (yield* attributesNow(live, password));
      }
      const row = yield* ifItFits(adoptable(c, olds));
      return row && Unowned(yield* attributesNow(row, password));
    }),
  reconcile: ({ id: logicalId, instanceId, olds, news, output }) =>
    Effect.gen(function* () {
      const name = yield* physical(logicalId, instanceId, news.name);
      const problem = problemOf(news, name);
      if (problem) return yield* invalid(problem);
      const c = yield* client(news.region);
      const password = Redacted.value(news.password);
      const own = output
        ? yield* stillThere(`KVStore instance ${output.instanceId}`, describe(c, output.instanceId))
        : yield* findOwn(c, instanceId);
      const adopted = own ? undefined : yield* adoptable(c, news);
      yield* approved("KVStore instance", instanceId, "instanceId", adopted?.InstanceId);
      const known = (own ?? adopted)?.InstanceId;
      const id =
        known ??
        (yield* c.rpc(
          "kvstore",
          "CreateInstance",
          {
            RegionId: c.region,
            InstanceName: name,
            Password: password,
            InstanceClass: news.instanceClass,
            EngineVersion: news.engineVersion ?? identityDefaults.engineVersion,
            InstanceType: "Redis",
            NodeType: news.nodeType ?? identityDefaults.nodeType,
            ShardCount: news.shardCount,
            Port: news.port ?? identityDefaults.port,
            ChargeType: "PostPaid",
            NetworkType: "VPC",
            VpcId: news.vpcId,
            VSwitchId: news.vSwitchId,
            ZoneId: news.zoneId,
            SecondaryZoneId: news.secondaryZoneId?.trim() || undefined,
            ...ownedBy(instanceId),
            // The same on every attempt of this request, and the tag finds its result later.
            Token: randomUUID(),
          },
          z.object({ InstanceId: z.string() }),
        )).InstanceId;
      const hasSize = (row: Row) =>
        [row.InstanceClass, row.RealInstanceClass].includes(news.instanceClass) &&
        (news.shardCount === undefined || (row.ShardCount ?? 1) === news.shardCount);
      const settled = (what: string, done: (row: Row) => boolean = () => true) =>
        poll(
          what,
          describe(c, id),
          (row) =>
            row?.InstanceStatus === "Normal" &&
            row.ConnectionDomain !== "" &&
            row.IsOrderCompleted !== false &&
            done(row),
          MINUTES,
        ).pipe(
          Effect.flatMap((row) =>
            row ? Effect.succeed(row) : Effect.fail(invalid("Missing KVStore instance")),
          ),
        );
      const before = yield* settled("KVStore provisioning");
      if (known !== undefined && !hasSize(before)) {
        yield* whenFree(
          c,
          c.rpc(
            "kvstore",
            "ModifyInstanceSpec",
            {
              RegionId: c.region,
              InstanceId: id,
              InstanceClass: news.instanceClass,
              ShardCount: news.shardCount,
              // The API forces a change unless it is told not to.
              ForceUpgrade: news.forceUpgrade === true,
              EffectiveTime: "Immediately",
              ClientToken: randomUUID(),
            },
            z.unknown(),
          ),
        );
        yield* settled("KVStore resize", hasSize);
      }
      const securityIps = sorted(news.securityIps);
      if (sorted((yield* allowlist(c, id)).split(",")).join() !== securityIps.join()) {
        yield* whenFree(
          c,
          c.rpc(
            "kvstore",
            "ModifySecurityIps",
            {
              InstanceId: id,
              SecurityIps: securityIps.join(),
              SecurityIpGroupName: GROUP,
              ModifyMode: "Cover",
            },
            z.unknown(),
          ),
        );
        yield* settled("KVStore allowlist");
      }
      const secure = news.ssl?.enabled === true;
      if ((yield* tls(c, id)) !== secure) {
        yield* whenFree(
          c,
          c.rpc(
            "kvstore",
            "ModifyInstanceSSL",
            { InstanceId: id, SSLEnabled: secure ? "Enable" : "Disable" },
            z.unknown(),
          ),
        );
        yield* poll("KVStore TLS", tls(c, id), (enabled) => enabled === secure, MINUTES);
        yield* settled("KVStore TLS");
      }
      // Nobody can read a password back. One that this did not set before counts as another.
      const passwordKnown =
        known === undefined || (output && olds && passwordIn(output) === password);
      if (!passwordKnown) {
        yield* whenFree(
          c,
          c.rpc(
            "kvstore",
            "ResetAccountPassword",
            // The default account has the ID of its instance as its name.
            { InstanceId: id, AccountName: id, AccountPassword: password },
            z.unknown(),
          ),
        );
        yield* settled("KVStore password");
      }
      const protects = news.deletionProtection !== false;
      const changes = {
        InstanceName: before.InstanceName === name ? undefined : name,
        InstanceReleaseProtection:
          (before.InstanceReleaseProtection === true) === protects ? undefined : protects,
      };
      if (Object.values(changes).some((value) => value !== undefined))
        yield* whenFree(
          c,
          c.rpc("kvstore", "ModifyInstanceAttribute", { InstanceId: id, ...changes }, z.unknown()),
        );
      const live = yield* settled(
        "KVStore settings",
        (row) => row.InstanceName === name && (row.InstanceReleaseProtection === true) === protects,
      );
      return yield* attributesOf(c, live, secure, password);
    }),
  delete: ({ output, olds }) =>
    Effect.gen(function* () {
      if (isProtected(olds, output)) return yield* refusal("deleting");
      const c = yield* client(output.region);
      const { instanceId } = output;
      // One that is still being built cannot be deleted.
      if (!(yield* built(c, instanceId))) return;
      yield* optional(
        whenFree(c, c.rpc("kvstore", "DeleteInstance", { InstanceId: instanceId }, z.unknown())),
      );
      yield* poll("KVStore deletion", describe(c, instanceId), (row) => !row, MINUTES);
    }),
}));
