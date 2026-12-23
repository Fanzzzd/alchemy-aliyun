import { randomUUID } from "node:crypto";
import * as Alchemy from "alchemy";
import * as Alchemist from "alchemy/Alchemist";
import { Effect, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import { z } from "zod";
import { it, expect } from "vitest";
import * as Aliyun from "../src/index.ts";
import { mockAlibabaCloud } from "./mockAlibabaCloud.ts";

const run = <A, E>(
  effect: Effect.Effect<A, E, Alchemist.Services | import("effect/Scope").Scope>,
) => Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(Alchemist.layer())));

async function database(initialProps: Partial<Aliyun.RDS.ServerlessPostgresProps> = {}) {
  const cloud = await mockAlibabaCloud();
  const state = Alchemy.inMemoryState();
  const password = Redacted.make(randomUUID());
  const stack = (enabled?: boolean, overrides: Partial<Aliyun.RDS.ServerlessPostgresProps> = {}) =>
    Alchemy.Stack(
      "Ssl",
      { providers: Aliyun.providers(cloud.credentials), state },
      Effect.gen(function* () {
        const db = yield* Aliyun.RDS.ServerlessPostgres("Database", {
          database: "demo",
          username: "app",
          vpcId: "test-vpc",
          vSwitchId: "test-switch",
          zoneId: "test-zone",
          securityIps: ["10.2.1.0/24"],
          password,
          ssl: enabled === undefined ? undefined : { enabled },
          ...overrides,
        });
        return {
          sslEnabled: db.sslEnabled,
          storageType: db.storageType,
          host: db.vpcHost,
          id: db.instanceId,
        };
      }),
    );
  const deploy = (enabled?: boolean, overrides: Partial<Aliyun.RDS.ServerlessPostgresProps> = {}) =>
    run(
      Alchemist.plan({
        stack: stack(enabled, overrides),
        operation: "deploy",
        stage: "test",
      }).pipe(Effect.flatMap(Alchemist.apply)),
    );
  const drift = () => run(Alchemist.Drift.scan({ stack: stack(true), stage: "test" }));
  try {
    const initial = await deploy(undefined, initialProps);
    const ready = {
      SSLEnabled: "Yes",
      CAType: "aliyun",
      ConnectionString: initial.host,
      LastModifyStatus: "Success",
    };
    return { cloud, ready, deploy, drift, initial, stack };
  } catch (e) {
    cloud.close();
    throw e;
  }
}

const standard = {
  engineVersion: "17.0",
  storageType: "cloud_essd",
  category: "serverless_basic",
} satisfies Partial<Aliyun.RDS.ServerlessPostgresProps>;
it.each([
  { before: {}, after: standard, action: "noop" },
  { before: standard, after: {}, action: "noop" },
  {
    before: { engineVersion: "16.0", deletionProtection: false },
    after: { deletionProtection: false },
    action: "replace",
  },
  {
    before: { storageType: "cloud_ssd", deletionProtection: false },
    after: { deletionProtection: false },
    action: "replace",
  },
  {
    before: { category: "serverless_standard", deletionProtection: false },
    after: { deletionProtection: false },
    action: "replace",
  },
  { before: standard, after: { storageGb: 40 }, action: "update" },
] satisfies Array<{
  before: Partial<Aliyun.RDS.ServerlessPostgresProps>;
  after: Partial<Aliyun.RDS.ServerlessPostgresProps>;
  action: "noop" | "update" | "replace";
}>)(
  "plans $action when RDS defaults change from $before to $after",
  async ({ before, after, action }) => {
    const { cloud, stack, initial } = await database(before);
    try {
      expect(initial.storageType).toBe(before.storageType ?? standard.storageType);
      const plan = await run(
        Alchemist.plan({
          stack: stack(undefined, after),
          operation: "deploy",
          stage: "test",
        }),
      );
      expect(plan.summary[action]).toBe(1);
    } finally {
      cloud.close();
    }
  },
);

it("reads the observed RDS storage type and falls back to the declared value only when omitted", async () => {
  const { cloud, drift, initial } = await database({
    storageType: "cloud_ssd",
  });
  try {
    const row = cloud.db.get(initial.id);
    if (!row) throw Error("Missing fixture");
    row.DBInstanceStorageType = "cloud_essd";
    expect((await drift()).resources[0]).toMatchObject({
      status: "drifted",
      actual: { storageType: "cloud_essd" },
    });
    cloud.settings.omitStorageType = true;
    expect(Alchemist.Drift.hasDrift(await drift())).toBe(false);
  } finally {
    cloud.close();
  }
});

it("treats omitted DatabasePrivileges as unknown during drift checks and updates", async () => {
  const { cloud, drift, deploy } = await database();
  try {
    cloud.settings.omitPrivileges = true;
    expect(Alchemist.Drift.hasDrift(await drift())).toBe(false);
    const start = cloud.actions.length;
    await deploy(true);
    expect(cloud.actions.slice(start)).toContain("DescribeAccounts");
    expect(cloud.actions).not.toContain("GrantAccountPrivilege");
    expect(Alchemist.Drift.hasDrift(await drift())).toBe(false);
  } finally {
    cloud.close();
  }
});

it("creates missing accounts and databases on adoption and repairs an out-of-band drop", async () => {
  const { cloud, initial, stack, deploy, drift } = await database();
  try {
    const row = cloud.db.get(initial.id);
    if (!row) throw Error("Missing fixture");
    delete row.AccountName;
    delete row.DBName;
    const adopted = Alchemy.Stack(
      "AdoptDatabase",
      {
        providers: Aliyun.providers(cloud.credentials),
        state: Alchemy.inMemoryState(),
      },
      Aliyun.RDS.ServerlessPostgres("Existing", {
        adoptId: initial.id,
        username: "app",
        database: "demo",
        vpcId: "test-vpc",
        vSwitchId: "test-switch",
        zoneId: "test-zone",
        securityIps: ["10.2.1.0/24"],
        password: Redacted.make(randomUUID()),
      }).pipe(Effect.asVoid),
    );
    const adopt = () =>
      run(
        Alchemist.plan({
          stack: adopted,
          stage: "test",
          operation: "deploy",
          adopt: true,
        }).pipe(Effect.flatMap(Alchemist.apply)),
      );
    const start = cloud.actions.length;
    // It only appears after the look for it, so nobody approved that.
    const missing = { status: 404, code: "InvalidDBInstanceId.NotFound" };
    cloud.faults.set("DescribeDBInstanceAttribute", [missing]);
    await expect(adopt()).rejects.toThrow(/Deploy again to adopt the RDS instance/);
    expect(cloud.actions.slice(start).filter((a) => !a.startsWith("Describe"))).toEqual([]);
    await adopt();
    const actions = cloud.actions.slice(start);
    expect(actions).toEqual(expect.arrayContaining(["CreateAccount", "CreateDatabase"]));
    expect(actions).not.toContain("ResetAccountPassword");
    expect(actions).not.toContain("CreateDBInstance");
    delete row.DBName;
    expect(Alchemist.Drift.hasDrift(await drift())).toBe(true);
    await run(
      Effect.gen(function* () {
        yield* Alchemist.Drift.execute(
          yield* Alchemist.Drift.scan({ stack: stack(), stage: "test" }),
        );
      }),
    );
    expect(row.DBName).toBe("demo");
    expect(cloud.actions.filter((a) => a === "CreateDatabase")).toHaveLength(3);
    const rotated = Redacted.make(randomUUID());
    await deploy(undefined, { password: rotated });
    expect(cloud.actions.filter((a) => a === "ResetAccountPassword")).toHaveLength(1);
    delete row.AccountName;
    await deploy(undefined, { password: Redacted.make(randomUUID()) });
    expect(cloud.actions.filter((a) => a === "ResetAccountPassword")).toHaveLength(1);
    expect(cloud.actions.filter((a) => a === "CreateAccount")).toHaveLength(3);
  } finally {
    cloud.close();
  }
});

it("grants ownership to a recreated account without recreating its database", async () => {
  const { cloud, initial, deploy, drift } = await database();
  try {
    const row = cloud.db.get(initial.id);
    if (!row) throw Error("Missing fixture");
    delete row.AccountName;
    const start = cloud.actions.length;
    await deploy(true);
    expect(
      cloud.actions
        .slice(start)
        .filter((action) =>
          [
            "CreateAccount",
            "CreateDatabase",
            "GrantAccountPrivilege",
            "ResetAccountPassword",
          ].includes(action),
        ),
    ).toEqual(["CreateAccount", "GrantAccountPrivilege"]);
    expect(row).toMatchObject({
      DBName: "demo",
      AccountName: "app",
      AccountPrivilege: "DBOwner",
    });
    expect(Alchemist.Drift.hasDrift(await drift())).toBe(false);
    await deploy(false);
    expect(cloud.actions.filter((action) => action === "GrantAccountPrivilege")).toHaveLength(1);
  } finally {
    cloud.close();
  }
});

it.each(["ReadOnly", undefined])(
  "repairs an explicit grant list without DBOwner (%j)",
  async (privilege) => {
    const { cloud, initial, drift } = await database();
    try {
      const row = cloud.db.get(initial.id);
      if (!row) throw Error("Missing fixture");
      if (privilege === undefined) delete row.AccountPrivilege;
      else row.AccountPrivilege = privilege;
      const start = cloud.actions.length;
      const scan = await drift();
      expect(scan.resources[0]).toMatchObject({
        status: "drifted",
        actual: { accountReady: false },
      });
      await run(Alchemist.Drift.execute(scan));
      expect(cloud.actions.slice(start)).toContain("GrantAccountPrivilege");
      expect(cloud.actions.slice(start)).not.toContain("CreateAccount");
      expect(row.AccountPrivilege).toBe("DBOwner");
      expect(Alchemist.Drift.hasDrift(await drift())).toBe(false);
    } finally {
      cloud.close();
    }
  },
);

it("disables SSL and reports the change when ssl is removed", async () => {
  const { cloud, deploy, initial, drift } = await database();
  try {
    expect(initial.sslEnabled).toBe(false);
    expect((await deploy(true)).sslEnabled).toBe(true);
    expect((await deploy()).sslEnabled).toBe(false);
    expect(cloud.db.get(initial.id)?.SSLEnabled).toBe("off");
    expect(Alchemist.Drift.hasDrift(await drift())).toBe(false);
  } finally {
    cloud.close();
  }
});

it("uses prior intent when RDS omits ServerlessConfig", async () => {
  const { cloud, deploy, drift } = await database();
  try {
    cloud.settings.omitScaling = true;
    await deploy(true);
    expect(cloud.specChanges).toHaveLength(0);
    await deploy(true, { maxCapacity: 5, switchForce: true });
    expect(cloud.specChanges).toHaveLength(1);
    expect(JSON.parse(cloud.specChanges[0].ServerlessConfiguration)).toMatchObject({
      MaxCapacity: 5,
      SwitchForce: true,
    });
    await deploy(false, { maxCapacity: 5, switchForce: true });
    expect(cloud.specChanges).toHaveLength(1);
    expect(Alchemist.Drift.hasDrift(await drift())).toBe(false);
  } finally {
    cloud.close();
  }
});

it("retries a historical SSL failure even if the old endpoint matches", async () => {
  const { cloud, ready, deploy } = await database();
  try {
    cloud.sslResponses.push({ ...ready, LastModifyStatus: "Failed" }, ready);
    expect((await deploy(true)).sslEnabled).toBe(true);
    expect(cloud.actions.filter((a) => a === "ModifyDBInstanceSSL")).toHaveLength(1);
    expect(cloud.sslResponses).toHaveLength(0);
  } finally {
    cloud.close();
  }
});

it("fails immediately when a retry of a historical SSL failure also fails", async () => {
  const { cloud, ready, deploy } = await database();
  try {
    const failed = { ...ready, LastModifyStatus: "failed" };
    cloud.sslResponses.push(failed, failed, ready);
    await expect(deploy(true)).rejects.toThrow(/RDS SSL configuration failed/);
    expect(cloud.actions.filter((a) => a === "ModifyDBInstanceSSL")).toHaveLength(1);
    expect(cloud.sslResponses).toEqual([ready]);
  } finally {
    cloud.close();
  }
});

it("waits for SSL success even when the flag already says Yes", async () => {
  const { cloud, deploy, ready, drift } = await database();
  try {
    cloud.sslResponses.push({ SSLEnabled: "" }, { ...ready, LastModifyStatus: "SETTING" }, ready);
    expect((await deploy(true)).sslEnabled).toBe(true);
    expect(cloud.sslResponses).toHaveLength(0);
    expect(cloud.actions.filter((a) => a === "ModifyDBInstanceSSL")).toHaveLength(1);
    cloud.sslResponses.push(ready);
    expect(Alchemist.Drift.hasDrift(await drift())).toBe(false);
  } finally {
    cloud.close();
  }
}, 15000);

it.each([
  { ConnectionString: "public.example.org" },
  { LastModifyStatus: "setting" },
  { LastModifyStatus: "failed" },
])("detects drift when SSL does not protect the VPC endpoint (%j)", async (override) => {
  const { cloud, deploy, ready, drift } = await database();
  try {
    await deploy(true);
    cloud.sslResponses.push({ ...ready, ...override });
    const scan = await drift();
    expect(scan.resources[0]).toMatchObject({
      status: "drifted",
      actual: { sslEnabled: false },
    });
  } finally {
    cloud.close();
  }
});

it("stops polling and fails when the SSL operation transitions from setting to failed", async () => {
  const { cloud, deploy, ready } = await database();
  try {
    cloud.sslResponses.push(
      { SSLEnabled: "No" },
      { ...ready, LastModifyStatus: "setting" },
      { ...ready, LastModifyStatus: "FAILED" },
      ready,
    );
    await expect(deploy(true)).rejects.toThrow(/RDS SSL configuration failed/);
    expect(cloud.sslResponses).toEqual([ready]);
  } finally {
    cloud.close();
  }
}, 12000);

it("binds SSL to the private endpoint when only a public name is covered", async () => {
  const { cloud, deploy, ready, initial } = await database();
  try {
    cloud.sslResponses.push({
      ...ready,
      ConnectionString: "public.example.org",
    });
    expect((await deploy(true)).sslEnabled).toBe(true);
    expect(cloud.db.get(initial.id)?.ConnectionString).toBe(initial.host);
    expect(cloud.actions).toContain("ModifyDBInstanceSSL");
  } finally {
    cloud.close();
  }
});

it.each([undefined, null, "", "off", "No"])(
  "treats %j as disabled without submitting another SSL change",
  async (value) => {
    const { cloud, deploy } = await database();
    try {
      cloud.sslResponses.push({ SSLEnabled: value });
      expect((await deploy(false)).sslEnabled).toBe(false);
      expect(cloud.actions).not.toContain("ModifyDBInstanceSSL");
    } finally {
      cloud.close();
    }
  },
);

it("rejects a combined storage and serverless change at the HTTP boundary", async () => {
  const { cloud, initial } = await database();
  try {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* (yield* Aliyun.AliyunEnvironment)();
        return yield* Effect.flip(
          client.rpc(
            "rds",
            "ModifyDBInstanceSpec",
            {
              DBInstanceId: initial.id,
              DBInstanceStorage: 40,
              Direction: "Serverless",
              ServerlessConfiguration: JSON.stringify({
                MinCapacity: 0.5,
                MaxCapacity: 4,
                AutoPause: true,
                SwitchForce: true,
              }),
            },
            z.unknown(),
          ),
        );
      }).pipe(
        Effect.provide(Aliyun.AliyunEnvironment.layer(cloud.credentials)),
        Effect.provide(FetchHttpClient.layer),
      ),
    );
    expect(result).toMatchObject({
      status: 400,
      code: "InvalidParameter.NotSupportModifyServerlessConfigAndDiskTogether",
    });
    expect(cloud.specChanges).toHaveLength(0);
  } finally {
    cloud.close();
  }
});

it("manages SSL through the DB proxy API for Serverless .rwlb. endpoints", async () => {
  const cloud = await mockAlibabaCloud();
  cloud.settings.rdsProxyEndpoint = true;
  cloud.settings.rdsPgDatabaseGrants = true;
  const state = Alchemy.inMemoryState();
  const password = Redacted.make(randomUUID());
  const stack = (enabled?: boolean) =>
    Alchemy.Stack(
      "ProxySsl",
      { providers: Aliyun.providers(cloud.credentials), state },
      Effect.gen(function* () {
        const db = yield* Aliyun.RDS.ServerlessPostgres("Database", {
          database: "demo",
          username: "app",
          vpcId: "test-vpc",
          vSwitchId: "test-switch",
          zoneId: "test-zone",
          securityIps: ["10.2.1.0/24"],
          password,
          ssl: enabled === undefined ? undefined : { enabled },
        });
        return { sslEnabled: db.sslEnabled, host: db.vpcHost, id: db.instanceId };
      }),
    );
  const deploy = (enabled?: boolean) =>
    run(
      Alchemist.plan({ stack: stack(enabled), operation: "deploy", stage: "test" }).pipe(
        Effect.flatMap(Alchemist.apply),
      ),
    );
  const drift = (enabled?: boolean) =>
    run(Alchemist.Drift.scan({ stack: stack(enabled), stage: "test" }));
  try {
    const initial = await deploy(false);
    expect(initial.host).toMatch(/\.rwlb\./);
    expect(initial.sslEnabled).toBe(false);
    expect(cloud.actions).not.toContain("ModifyDBInstanceSSL");
    expect(cloud.actions).not.toContain("ModifyDbProxyInstanceSsl");

    // Simulate Alibaba Cloud's real SSL_MODIFYING transition (including transient omitted endpoints).
    const proxyEndpoint = {
      DBProxyConnectStringItems: {
        DBProxyConnectStringItems: [
          { DBProxyConnectString: initial.host, DBProxyEndpointName: initial.id },
        ],
      },
    };
    cloud.proxyStatusResponses.push(
      { DBProxyInstanceStatus: "Running", ...proxyEndpoint },
      { DBProxyInstanceStatus: "SSL_MODIFYING" },
      { DBProxyInstanceStatus: "Running", ...proxyEndpoint },
    );
    const enabledOut = await deploy(true);
    expect(enabledOut.sslEnabled).toBe(true);
    expect(cloud.actions).not.toContain("ModifyDBInstanceSSL");
    expect(cloud.proxySslChanges.map((call) => call.DbProxySslEnabled)).toEqual(["1"]);
    expect(Alchemist.Drift.hasDrift(await drift(true))).toBe(false);

    // Re-deploying with SSL still enabled must be a no-op.
    await deploy(true);
    expect(cloud.proxySslChanges).toHaveLength(1);

    // Mid-modification proxy status (even without endpoints listed) reports SSL drift.
    cloud.proxyStatusResponses.push({ DBProxyInstanceStatus: "SSL_MODIFYING" });
    expect((await drift(true)).resources[0]).toMatchObject({
      status: "drifted",
      actual: { sslEnabled: false },
    });

    // Expired cert for the matching host triggers drift and renews with DbProxySslEnabled=2.
    const row = cloud.db.get(initial.id);
    if (!row) throw Error("Missing fixture");
    row.ProxySSLExpiredTime = "2020-01-01T00:00:00Z";
    const expiredScan = await drift(true);
    expect(expiredScan.resources[0]).toMatchObject({
      status: "drifted",
      actual: { sslEnabled: false },
    });
    await run(Alchemist.Drift.execute(expiredScan));
    expect(cloud.proxySslChanges.map((call) => call.DbProxySslEnabled)).toEqual(["1", "2"]);
    expect(Alchemist.Drift.hasDrift(await drift(true))).toBe(false);

    // Wrong CN cert when SSL is enabled triggers drift and rebinds with DbProxySslEnabled=1.
    row.ProxySSLHost = "other.rwlb.cnhk.rds.aliyuncs.com";
    const wrongCnEnabledScan = await drift(true);
    expect(wrongCnEnabledScan.resources[0]).toMatchObject({
      status: "drifted",
      actual: { sslEnabled: false },
    });
    await run(Alchemist.Drift.execute(wrongCnEnabledScan));
    expect(cloud.proxySslChanges.map((call) => call.DbProxySslEnabled)).toEqual(["1", "2", "1"]);
    expect(row.ProxySSLHost).toBe(initial.host);
    expect(Alchemist.Drift.hasDrift(await drift(true))).toBe(false);

    // Disabling proxy SSL clears the certificate cleanly.
    const disabledOut = await deploy(false);
    expect(disabledOut.sslEnabled).toBe(false);
    expect(cloud.proxySslChanges.map((call) => call.DbProxySslEnabled)).toEqual([
      "1",
      "2",
      "1",
      "0",
    ]);
    expect(Alchemist.Drift.hasDrift(await drift(false))).toBe(false);

    // Non-running proxy with no cert must not falsely report SSL as enabled.
    cloud.proxyStatusResponses.push({ DBProxyInstanceStatus: "Restarting", ...proxyEndpoint });
    expect(Alchemist.Drift.hasDrift(await drift(false))).toBe(false);

    // Wrong CN cert when SSL is disabled must still report drift even if the first proxy read omits endpoints.
    row.ProxySSLEnabled = "1";
    row.ProxySSLHost = "other.rwlb.cnhk.rds.aliyuncs.com";
    cloud.proxyStatusResponses.push(
      { DBProxyInstanceStatus: "Running" },
      { DBProxyInstanceStatus: "Running", ...proxyEndpoint },
    );
    const wrongCnDisabledScan = await drift(false);
    expect(wrongCnDisabledScan.resources[0]).toMatchObject({
      status: "drifted",
      actual: { sslEnabled: true },
    });
    await run(Alchemist.Drift.execute(wrongCnDisabledScan));
    expect(cloud.proxySslChanges.map((call) => call.DbProxySslEnabled)).toEqual([
      "1",
      "2",
      "1",
      "0",
      "0",
    ]);
    expect(Alchemist.Drift.hasDrift(await drift(false))).toBe(false);

    // Pre-existing SSL_MODIFYING or Running with transiently omitted endpoints waits to settle without duplicate calls.
    row.ProxySSLEnabled = "1";
    row.ProxySSLHost = initial.host;
    cloud.proxyStatusResponses.push(
      { DBProxyInstanceStatus: "SSL_MODIFYING" },
      { DBProxyInstanceStatus: "Running" },
      { DBProxyInstanceStatus: "Running", ...proxyEndpoint },
    );
    const settledOut = await deploy(true);
    expect(settledOut.sslEnabled).toBe(true);
    expect(cloud.proxySslChanges).toHaveLength(5);
    expect(Alchemist.Drift.hasDrift(await drift(true))).toBe(false);
  } finally {
    cloud.close();
  }
}, 30000);

it("reads PostgreSQL database ownership from DescribeDatabases when DescribeAccounts returns an empty list", async () => {
  const cloud = await mockAlibabaCloud();
  cloud.settings.rdsPgDatabaseGrants = true;
  const state = Alchemy.inMemoryState();
  const password = Redacted.make(randomUUID());
  const stack = () =>
    Alchemy.Stack(
      "PgGrants",
      { providers: Aliyun.providers(cloud.credentials), state },
      Effect.gen(function* () {
        const db = yield* Aliyun.RDS.ServerlessPostgres("Database", {
          database: "demo",
          username: "app",
          vpcId: "test-vpc",
          vSwitchId: "test-switch",
          zoneId: "test-zone",
          securityIps: ["10.2.1.0/24"],
          password,
        });
        return { id: db.instanceId };
      }),
    );
  const deploy = () =>
    run(
      Alchemist.plan({ stack: stack(), operation: "deploy", stage: "test" }).pipe(
        Effect.flatMap(Alchemist.apply),
      ),
    );
  const drift = () => run(Alchemist.Drift.scan({ stack: stack(), stage: "test" }));
  try {
    const initial = await deploy();
    expect(Alchemist.Drift.hasDrift(await drift())).toBe(false);
    expect(cloud.actions).not.toContain("GrantAccountPrivilege");

    // Downgrading the database-level grant triggers drift and repair.
    const row = cloud.db.get(initial.id);
    if (!row) throw Error("Missing fixture");
    row.AccountPrivilege = "ReadOnly";
    const scan = await drift();
    expect(scan.resources[0]).toMatchObject({
      status: "drifted",
      actual: { accountReady: false },
    });
    await run(Alchemist.Drift.execute(scan));
    expect(cloud.actions.filter((a) => a === "GrantAccountPrivilege")).toHaveLength(1);
    expect(Alchemist.Drift.hasDrift(await drift())).toBe(false);
  } finally {
    cloud.close();
  }
});
