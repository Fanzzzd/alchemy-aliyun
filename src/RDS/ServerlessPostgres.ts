import { Resource } from "alchemy/Resource";
import { Unowned } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import { Effect, Redacted } from "effect";
import { z } from "zod";
import type { AliyunRegion } from "../Region.js";
import type { Client } from "../Protocol/client.js";
import { encode } from "../Protocol/common.js";
import { ifItFits, optional, provider, replacement } from "../Lifecycle.js";
import { invalid, poll } from "../Errors.js";

const category = z.enum(["serverless_basic", "serverless_standard"]);
export interface ServerlessPostgresProps {
  region?: AliyunRegion;
  vpcId: string;
  vSwitchId: string;
  zoneId: string;
  securityIps: [string, ...string[]];
  engineVersion?: string;
  category?: z.infer<typeof category>;
  minCapacity?: number;
  maxCapacity?: number;
  autoPause?: boolean;
  switchForce?: boolean;
  storageGb?: number;
  storageType?: string;
  deletionProtection?: boolean;
  ssl?: { enabled: boolean; caType?: "aliyun" };
  adoptId?: string;
  username: string;
  database: string;
  password: Redacted.Redacted<string>;
}
type Props = ServerlessPostgresProps;
interface Attributes {
  instanceId: string;
  vpcHost: string;
  port: number;
  database: string;
  username: string;
  connectionString: Redacted.Redacted<string>;
  region: string;
  category: z.infer<typeof category>;
  engineVersion: string;
  storageGb: number;
  storageType: string;
  minCapacity: number;
  maxCapacity: number;
  autoPause: boolean;
  switchForce: boolean;
  status: string;
  deletionProtection: boolean;
  sslEnabled: boolean;
  accountReady: boolean;
  databaseReady: boolean;
}
/**
 * A serverless PostgreSQL instance of ApsaraDB RDS, with an account that owns a database. It
 * has an address inside its VPC only, and is kept until `deletionProtection: false` is
 * deployed.
 */
export type ServerlessPostgres = Resource<"Aliyun.RDS.ServerlessPostgres", Props, Attributes>;
export const ServerlessPostgres = Resource<ServerlessPostgres>("Aliyun.RDS.ServerlessPostgres");
const identityDefaults = {
  engineVersion: "17.0",
  category: "serverless_basic",
  storageType: "cloud_essd",
} satisfies Pick<Props, "engineVersion" | "category" | "storageType">;
const defaults = (p: Props) =>
  ({
    minCapacity: 0.5,
    maxCapacity: 2,
    autoPause: true,
    switchForce: false,
    storageGb: 20,
    deletionProtection: true,
    ...p,
    engineVersion: p.engineVersion?.trim() || identityDefaults.engineVersion,
    storageType: p.storageType?.trim() || identityDefaults.storageType,
    category: p.category ?? identityDefaults.category,
    ssl: p.ssl ?? { enabled: false },
  }) satisfies Props;
const serverless = (p: ReturnType<typeof defaults>) =>
  JSON.stringify({
    MinCapacity: p.minCapacity,
    MaxCapacity: p.maxCapacity,
    AutoPause: p.autoPause,
    SwitchForce: p.switchForce,
  });
const shrinking = () =>
  invalid(
    "Alibaba Cloud RDS does not support shrinking storage. Migrate to a new instance instead.",
  );
const accounts = z.object({
  Accounts: z.object({
    DBInstanceAccount: z.array(
      z.object({
        AccountName: z.string(),
        AccountStatus: z.string(),
        DatabasePrivileges: z
          .object({
            DatabasePrivilege: z
              .array(
                z.object({
                  DBName: z.string(),
                  AccountPrivilege: z.string(),
                }),
              )
              .nullish(),
          })
          .nullish(),
      }),
    ),
  }),
});
const databases = z.object({
  Databases: z.object({
    Database: z.array(
      z.object({
        DBName: z.string(),
        DBStatus: z.string(),
        Accounts: z
          .object({
            AccountPrivilegeInfo: z
              .array(
                z.object({
                  Account: z.string(),
                  AccountPrivilege: z.string(),
                }),
              )
              .nullish(),
          })
          .nullish(),
      }),
    ),
  }),
});
const isOwnerPrivilege = (privilege: string) => /^(?:dbowner|all)$/i.test(privilege.trim());
function hasOwnership(
  account:
    | {
        privileges?: ReadonlyArray<{ DBName: string; AccountPrivilege: string }> | null;
      }
    | undefined,
  database:
    | {
        accounts?: ReadonlyArray<{ Account: string; AccountPrivilege: string }> | null;
      }
    | undefined,
  p: Pick<Props, "database" | "username">,
): boolean | undefined {
  // RDS PostgreSQL often returns an empty DatabasePrivilege array from DescribeAccounts
  // and reports the database owner under DescribeDatabases.Accounts.AccountPrivilegeInfo.
  if (
    account?.privileges?.some(
      (grant) => grant.DBName === p.database && isOwnerPrivilege(grant.AccountPrivilege),
    ) ||
    database?.accounts?.some(
      (grant) => grant.Account === p.username && isOwnerPrivilege(grant.AccountPrivilege),
    )
  )
    return true;
  // Missing privilege metadata on both responses is inconclusive. An explicit
  // list without a matching grant means this account does not own the database.
  if (account?.privileges == null && database?.accounts == null) return undefined;
  return false;
}
function databaseResources(c: Client, DBInstanceId: string, p: Props) {
  const accountStatus = c
    .rpc("rds", "DescribeAccounts", { DBInstanceId, AccountName: p.username }, accounts)
    .pipe(
      Effect.map(({ Accounts }) => {
        const account = Accounts.DBInstanceAccount.find((a) => a.AccountName === p.username);
        if (!account) return;
        return {
          available: account.AccountStatus === "Available",
          privileges: account.DatabasePrivileges?.DatabasePrivilege,
        };
      }),
    );
  const databaseInfo = c
    .rpc("rds", "DescribeDatabases", { DBInstanceId, DBName: p.database }, databases)
    .pipe(
      Effect.map((r) => {
        const db = r.Databases.Database.find((d) => d.DBName === p.database);
        if (!db) return;
        return {
          status: db.DBStatus,
          accounts: db.Accounts?.AccountPrivilegeInfo,
        };
      }),
    );
  return { accountStatus, databaseInfo };
}
const attributes = z.object({
  Items: z.object({
    DBInstanceAttribute: z.array(
      z.object({
        DBInstanceStatus: z.string(),
        ConnectionString: z.string().optional(),
        ProxyType: z.coerce.number().optional(),
        Port: z.coerce.number().optional(),
        DBInstanceStorage: z.coerce.number(),
        DBInstanceStorageType: z.string().nullish(),
        Category: z.string().toLowerCase().pipe(category),
        EngineVersion: z.string(),
        VpcId: z.string().optional(),
        VPCId: z.string().optional(),
        DeletionProtection: z.boolean().optional(),
        ServerlessConfig: z
          .object({
            ScaleMin: z.coerce.number(),
            ScaleMax: z.coerce.number(),
            AutoPause: z.boolean().optional(),
            SwitchForce: z.boolean().optional(),
          })
          .optional(),
      }),
    ),
  }),
});
const sslResponse = z.object({
  SSLEnabled: z
    .string()
    .nullish()
    .transform((value) => ["on", "yes"].includes(value?.trim().toLowerCase() ?? "")),
  CAType: z.string().nullish(),
  ConnectionString: z.string().nullish(),
  LastModifyStatus: z.string().toLowerCase().nullish(),
});
type SslStatus = z.infer<typeof sslResponse>;
const sslStatus = (c: Client, DBInstanceId: string) =>
  c.rpc("rds", "DescribeDBInstanceSSL", { DBInstanceId }, sslResponse);
const settled = (status: SslStatus) =>
  status.LastModifyStatus !== "setting" && status.LastModifyStatus !== "failed";
const protectsEndpoint = (status: SslStatus, host: string) =>
  status.SSLEnabled &&
  status.CAType === "aliyun" &&
  status.ConnectionString === host &&
  settled(status);

const proxyResponse = z.object({
  DBProxyInstanceStatus: z.string().nullish(),
  DBProxyConnectStringItems: z
    .object({
      DBProxyConnectStringItems: z
        .array(
          z.object({
            DBProxyConnectString: z.string().nullish(),
            DBProxyEndpointName: z.string().nullish(),
          }),
        )
        .nullish(),
    })
    .nullish(),
});
const proxySslResponse = z.object({
  DbProxyCertListItems: z
    .object({
      DbProxyCertListItems: z
        .array(
          z.object({
            EndpointName: z.string().nullish(),
            CertCommonName: z.string().nullish(),
            SslExpiredTime: z.string().nullish(),
          }),
        )
        .nullish(),
    })
    .nullish(),
});
const parseSslExpiredTime = (value: string | null | undefined): number | undefined => {
  const trimmed = value?.trim();
  if (!trimmed) return;
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(trimmed)
    ? `${trimmed.replace(" ", "T")}Z`
    : trimmed;
  const timestamp = Date.parse(iso);
  return Number.isNaN(timestamp) ? undefined : timestamp;
};
// RDS PostgreSQL Serverless exposes its VPC address through a built-in database proxy
// (.rwlb.*.rds.aliyuncs.com, ProxyType 2), whose TLS is managed by the proxy SSL APIs.
const isProxyEndpoint = (attr: Pick<Instance, "ProxyType">, host: string) =>
  attr.ProxyType === 2 || /\.rwlb\./i.test(host);

const proxySslStatus = Effect.fn(function* (c: Client, DBInstanceId: string, host: string) {
  const proxy = yield* c.rpc(
    "rds",
    "DescribeDBProxy",
    { DBInstanceId, RegionId: c.region },
    proxyResponse,
  );
  const proxySettled = (proxy.DBProxyInstanceStatus?.trim().toLowerCase() ?? "") === "running";
  const target = host.trim().toLowerCase();
  const endpoint = proxy.DBProxyConnectStringItems?.DBProxyConnectStringItems?.find(
    (item) =>
      item.DBProxyConnectString?.trim().toLowerCase() === target &&
      Boolean(item.DBProxyEndpointName?.trim()),
  );
  const endpointId = endpoint?.DBProxyEndpointName?.trim();
  if (!endpointId)
    return {
      endpointId: undefined,
      settled: false,
      active: false,
      expired: false,
      hasCert: false,
    };
  const certs = yield* c.rpc(
    "rds",
    "GetDbProxyInstanceSsl",
    { DbInstanceId: DBInstanceId, RegionId: c.region },
    proxySslResponse,
  );
  const items = (certs.DbProxyCertListItems?.DbProxyCertListItems ?? []).filter(
    (item) => !item.EndpointName || item.EndpointName === endpointId,
  );
  const now = Date.now();
  const matchingItems = items.filter(
    (item) => item.CertCommonName?.trim().toLowerCase() === target,
  );
  const active = matchingItems.some((item) => {
    const expiresAt = parseSslExpiredTime(item.SslExpiredTime);
    return expiresAt !== undefined && expiresAt > now;
  });
  const expired =
    !active &&
    matchingItems.some((item) => {
      const expiresAt = parseSslExpiredTime(item.SslExpiredTime);
      return expiresAt !== undefined && expiresAt <= now;
    });
  const hasCert = items.some((item) =>
    Boolean(item.CertCommonName?.trim() || item.SslExpiredTime?.trim()),
  );
  return { endpointId, settled: proxySettled, active, expired, hasCert };
});

const readSslEnabled = Effect.fn(function* (
  c: Client,
  DBInstanceId: string,
  attr: Pick<Instance, "ProxyType">,
  host: string,
  desiredEnabled: boolean,
) {
  if (isProxyEndpoint(attr, host)) {
    const read = proxySslStatus(c, DBInstanceId, host);
    const initial = yield* read;
    if (desiredEnabled) return initial.settled && initial.active;
    const resolved = initial.endpointId
      ? initial
      : yield* poll("RDS proxy endpoint lookup", read, (s) => s.endpointId !== undefined, 5);
    return resolved.hasCert;
  }
  return protectsEndpoint(yield* sslStatus(c, DBInstanceId), host);
});

const configureProxySsl = Effect.fn(function* (
  c: Client,
  DBInstanceId: string,
  host: string,
  ssl: NonNullable<Props["ssl"]>,
) {
  const read = proxySslStatus(c, DBInstanceId, host);
  const matches = (s: { settled: boolean; active: boolean; hasCert: boolean }) =>
    s.settled && (ssl.enabled ? s.active : !s.hasCert);
  const initial = yield* read;
  const current = !initial.settled
    ? yield* poll("Pending RDS proxy SSL change", read, (s) => s.settled, 45)
    : initial;
  if (matches(current)) return { enabled: current.settled && current.active, host };
  if (!current.endpointId)
    return yield* invalid(`Missing RDS proxy endpoint for ${host} on ${DBInstanceId}`);
  const action = !ssl.enabled ? "0" : current.expired ? "2" : "1";
  yield* c.rpc(
    "rds",
    "ModifyDbProxyInstanceSsl",
    {
      DbInstanceId: DBInstanceId,
      DbProxyEndpointId: current.endpointId,
      DbProxyConnectString: host,
      DbProxySslEnabled: action,
      RegionId: c.region,
    },
    z.unknown(),
  );
  const done = yield* poll("RDS proxy SSL configuration", read, matches, 45);
  return { enabled: done.settled && done.active, host };
});

const configureSsl = Effect.fn(function* (
  c: Client,
  DBInstanceId: string,
  attr: Pick<Instance, "ProxyType">,
  ConnectionString: string,
  ssl: NonNullable<Props["ssl"]>,
) {
  if (isProxyEndpoint(attr, ConnectionString))
    return yield* configureProxySsl(c, DBInstanceId, ConnectionString, ssl);
  const read = sslStatus(c, DBInstanceId);
  const matches = (s: SslStatus) =>
    ssl.enabled ? protectsEndpoint(s, ConnectionString) : settled(s) && !s.SSLEnabled;
  const checked = read.pipe(
    Effect.flatMap((s) =>
      s.LastModifyStatus === "failed"
        ? Effect.fail(invalid("RDS SSL configuration failed for " + DBInstanceId))
        : Effect.succeed(s),
    ),
  );
  // A historical failure must allow the next deploy to submit a fresh change.
  // Only an operation we are waiting on uses checked and fails immediately.
  const initial = yield* read;
  const current =
    initial.LastModifyStatus === "setting"
      ? yield* poll("Pending RDS SSL change", checked, (s) => s.LastModifyStatus !== "setting", 45)
      : initial;
  if (matches(current))
    return { enabled: protectsEndpoint(current, ConnectionString), host: ConnectionString };
  yield* c.rpc(
    "rds",
    "ModifyDBInstanceSSL",
    {
      DBInstanceId,
      ConnectionString,
      SSLEnabled: ssl.enabled ? 1 : 0,
      CAType: ssl.enabled ? (ssl.caType ?? "aliyun") : undefined,
    },
    z.unknown(),
  );
  const done = yield* poll("RDS SSL configuration", checked, matches, 45);
  return { enabled: protectsEndpoint(done, ConnectionString), host: ConnectionString };
});
type Instance = z.infer<typeof attributes>["Items"]["DBInstanceAttribute"][number];
const matchesScaling = (
  config: Instance["ServerlessConfig"],
  target: ReturnType<typeof defaults>,
) =>
  config?.ScaleMin === target.minCapacity &&
  config.ScaleMax === target.maxCapacity &&
  (config.AutoPause ?? true) === target.autoPause &&
  (config.SwitchForce ?? false) === target.switchForce;

const describe = Effect.fn(function* (c: Client, instanceId: string) {
  const result = yield* optional(
    c.rpc("rds", "DescribeDBInstanceAttribute", { DBInstanceId: instanceId }, attributes),
  );
  return result?.Items.DBInstanceAttribute[0];
});
/** The instance to take over, if there is to be one. */
const adoptable = Effect.fn(function* (c: Client, { adoptId, vpcId }: Props) {
  if (!adoptId) return;
  const row = yield* describe(c, adoptId);
  return row && (row.VpcId ?? row.VPCId) === vpcId
    ? row
    : yield* invalid("Adopted RDS instance must belong to requested VPC");
});
function toAttributes(c: Client, id: string, p: Props, attr: Instance) {
  const config = defaults(p);
  const vpcHost = attr.ConnectionString,
    port = attr.Port ?? 5432;
  if (!vpcHost || !/^[a-zA-Z0-9.-]+$/.test(vpcHost))
    return Effect.fail(invalid("Missing RDS VPC endpoint"));
  const { username, password, database } = p;
  return Effect.succeed({
    instanceId: id,
    vpcHost,
    port,
    database,
    username,
    region: c.region,
    category: attr.Category,
    engineVersion: attr.EngineVersion,
    storageGb: attr.DBInstanceStorage,
    storageType: attr.DBInstanceStorageType ?? config.storageType,
    status: attr.DBInstanceStatus,
    minCapacity: attr.ServerlessConfig?.ScaleMin ?? config.minCapacity,
    maxCapacity: attr.ServerlessConfig?.ScaleMax ?? config.maxCapacity,
    autoPause: attr.ServerlessConfig?.AutoPause ?? config.autoPause,
    switchForce: attr.ServerlessConfig?.SwitchForce ?? config.switchForce,
    deletionProtection: attr.DeletionProtection ?? config.deletionProtection,
    connectionString: Redacted.make(
      `postgresql://${encode(username)}:${encode(Redacted.value(password))}@${vpcHost}:${port}/${encode(database)}`,
    ),
  });
}
export const postgresProvider = provider(ServerlessPostgres, (client) => ({
  stables: ["instanceId", "region", "database", "username"],
  diff: ({ olds, news, output }) => {
    if (
      isResolved<Props>(news) &&
      defaults(news).storageGb < (output?.storageGb ?? defaults(olds).storageGb)
    )
      return Effect.fail(shrinking());
    return replacement<Props>({ client, olds, news, output, identityDefaults }, [
      "vpcId",
      "vSwitchId",
      "zoneId",
      "engineVersion",
      "category",
      "storageType",
      "username",
      "database",
      "adoptId",
    ]).pipe(
      Effect.flatMap((diff) =>
        diff?.action === "replace" &&
        (olds.deletionProtection !== false || output?.deletionProtection)
          ? Effect.fail(
              invalid(
                "Disable RDS deletion protection in a separate deployment before replacement.",
              ),
            )
          : Effect.succeed(diff),
      ),
    );
  },
  read: ({ olds, output: previous }) =>
    Effect.gen(function* () {
      const id = previous?.instanceId ?? olds.adoptId;
      if (!id) return;
      const c = yield* client(previous?.region ?? olds.region),
        a = yield* previous ? describe(c, id) : ifItFits(adoptable(c, olds));
      if (!a) return;
      const attrs = yield* toAttributes(c, id, olds, a);
      const { accountStatus, databaseInfo } = databaseResources(c, id, olds);
      const account = yield* accountStatus;
      const database = yield* databaseInfo;
      const ownsDatabase = hasOwnership(account, database, olds);
      const live = {
        ...attrs,
        sslEnabled: yield* readSslEnabled(c, id, a, attrs.vpcHost, defaults(olds).ssl.enabled),
        accountReady: Boolean(account?.available && ownsDatabase !== false),
        databaseReady: database?.status === "Running",
      };
      return previous ? live : Unowned(live);
    }),
  reconcile: ({ news, olds, output: previous, instanceId }) =>
    Effect.gen(function* () {
      const p = defaults(news);
      if (p.storageGb < (previous?.storageGb ?? 0)) return yield* shrinking();
      if (
        !(p.minCapacity >= 0.5 && p.maxCapacity >= p.minCapacity && p.storageGb >= 20) ||
        !p.securityIps.length ||
        p.securityIps.some((ip) => ip === "0.0.0.0/0" || ip === "::/0")
      )
        return yield* invalid("Invalid RDS capacity, storage or network allowlist");
      const c = yield* client(p.region),
        RegionId = c.region;
      // One that fits is in `previous` by now. A new one in its place is not what was asked for.
      if (!previous && (yield* adoptable(c, news)))
        return yield* invalid(`Deploy again to adopt the RDS instance ${news.adoptId}`);
      const spec = {
        DBInstanceStorage: p.storageGb,
        DBInstanceStorageType: p.storageType,
        DBInstanceClass:
          p.category === "serverless_basic" ? "pg.n2.serverless.1c" : "pg.n2.serverless.2c",
      };
      const DBInstanceId =
        previous?.instanceId ??
        (yield* c.rpc(
          "rds",
          "CreateDBInstance",
          {
            RegionId,
            ...spec,
            ClientToken: instanceId,
            Engine: "PostgreSQL",
            EngineVersion: p.engineVersion,
            Category: p.category,
            PayType: "Serverless",
            DBInstanceNetType: "Intranet",
            InstanceNetworkType: "VPC",
            VPCId: p.vpcId,
            VSwitchId: p.vSwitchId,
            ZoneId: p.zoneId,
            SecurityIPList: p.securityIps.join(","),
            ServerlessConfig: serverless(p),
            DeletionProtection: p.deletionProtection,
          },
          z.object({ DBInstanceId: z.string() }),
        )).DBInstanceId;
      const wait = poll(
        "RDS provisioning",
        describe(c, DBInstanceId),
        (a) => a?.DBInstanceStatus === "Running" && !!a.ConnectionString,
        45,
      );
      let existing = yield* wait;
      if (!existing?.ConnectionString) return yield* invalid("Missing RDS instance");
      if (existing.DBInstanceStorage > p.storageGb) return yield* shrinking();
      // RDS rejects storage and elastic settings in the same request. Always
      // re-read the service after expansion so an interrupted apply can resume.
      const read = describe(c, DBInstanceId);
      const diskReady = (a: Instance | undefined) =>
        a?.DBInstanceStatus === "Running" && a.DBInstanceStorage >= p.storageGb;
      if (previous && existing.DBInstanceStorage < p.storageGb) {
        yield* c.rpc(
          "rds",
          "ModifyDBInstanceSpec",
          {
            DBInstanceId,
            PayType: "Serverless",
            Direction: "Up",
            DBInstanceStorage: p.storageGb,
          },
          z.unknown(),
        );
        existing = yield* poll("RDS storage expansion", read, diskReady, 45);
      }
      // Some RDS editions omit the serverless settings in the read response.
      // In that case only submit an actual change in the requested settings.
      const scalingChanged =
        existing?.ServerlessConfig !== undefined
          ? !matchesScaling(existing.ServerlessConfig, p)
          : olds !== undefined && serverless(defaults(olds)) !== serverless(p);
      if (previous && scalingChanged) {
        yield* c.rpc(
          "rds",
          "ModifyDBInstanceSpec",
          {
            DBInstanceId,
            DBInstanceClass: spec.DBInstanceClass,
            PayType: "Serverless",
            Direction: "Serverless",
            ServerlessConfiguration: serverless(p),
          },
          z.unknown(),
        );
        existing = yield* poll(
          "RDS serverless configuration",
          read,
          (a) => diskReady(a) && (!a?.ServerlessConfig || matchesScaling(a.ServerlessConfig, p)),
          45,
        );
      }
      if (!existing?.ConnectionString)
        return yield* invalid("Missing RDS endpoint after specification change");
      const ssl = yield* configureSsl(c, DBInstanceId, existing, existing.ConnectionString, p.ssl);
      yield* wait;
      if (
        previous &&
        (existing.DeletionProtection ?? previous.deletionProtection) !== p.deletionProtection
      )
        yield* c.rpc(
          "rds",
          "ModifyDBInstanceDeletionProtection",
          { DBInstanceId, DeletionProtection: p.deletionProtection },
          z.unknown(),
        );
      if (!previous || !deepEqual(olds?.securityIps, p.securityIps))
        yield* c.rpc(
          "rds",
          "ModifySecurityIps",
          {
            DBInstanceId,
            SecurityIps: p.securityIps.join(","),
            ModifyMode: "Cover",
            WhitelistNetworkType: "VPC",
          },
          z.unknown(),
        );
      const account = {
        DBInstanceId,
        AccountName: p.username,
        AccountPassword: Redacted.value(p.password),
      };
      const { accountStatus, databaseInfo } = databaseResources(c, DBInstanceId, p);
      const existingAccount = yield* accountStatus;
      if (!existingAccount)
        yield* c.rpc("rds", "CreateAccount", { ...account, AccountType: "Normal" }, z.unknown());
      if (!existingAccount?.available)
        yield* poll("RDS account creation", accountStatus, (s) => s?.available === true);
      if (existingAccount && olds && !deepEqual(olds.password, p.password))
        yield* c.rpc("rds", "ResetAccountPassword", account, z.unknown());
      const existingDatabase = yield* databaseInfo;
      const owner = {
        DBInstanceId,
        DBName: p.database,
        AccountName: p.username,
        AccountPrivilege: "DBOwner",
      };
      if (!existingDatabase)
        yield* c.rpc(
          "rds",
          "CreateDatabase",
          { ...owner, CharacterSetName: "UTF8,C,en_US.utf8" },
          z.unknown(),
        );
      if (existingDatabase?.status !== "Running")
        yield* poll("RDS database creation", databaseInfo, (s) => s?.status === "Running");

      // CreateDatabase grants ownership only for a new database. An adopted
      // database or a recreated account needs its own explicit grant.
      const ownsDatabase = hasOwnership(existingAccount, existingDatabase, p);
      if (existingDatabase && (!existingAccount || ownsDatabase === false))
        yield* c.rpc("rds", "GrantAccountPrivilege", owner, z.unknown());

      const live = yield* wait;
      if (!live) return yield* invalid("Instance missing after update");
      const attrs = yield* toAttributes(c, DBInstanceId, p, live);
      return {
        ...attrs,
        sslEnabled: ssl.enabled && ssl.host.toLowerCase() === attrs.vpcHost.toLowerCase(),
        accountReady: true,
        databaseReady: true,
      };
    }),
  delete: ({ output, olds }) =>
    Effect.gen(function* () {
      if (olds.deletionProtection !== false || output.deletionProtection)
        return yield* invalid(
          "RDS deletion protection is enabled. Apply deletionProtection: false separately before deleting or replacing this database.",
        );
      const c = yield* client(output.region);
      yield* optional(
        c.rpc("rds", "DeleteDBInstance", { DBInstanceId: output.instanceId }, z.unknown()),
      );
      yield* poll("RDS deletion", describe(c, output.instanceId), (a) => !a, 45);
    }),
}));
