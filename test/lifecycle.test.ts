import { expect, it, vi } from "vitest";
import { Effect, Redacted } from "effect";
import * as Alchemy from "alchemy";
import * as Alchemist from "alchemy/Alchemist";
import * as Adapter from "alchemy/DNS/Adapter";
import * as Aliyun from "../src/index.ts";
import { mockAlibabaCloud } from "./mockAlibabaCloud.ts";
import { randomUUID } from "node:crypto";
import { FetchHttpClient } from "effect/http";
import { z } from "zod";

const execute = <A, E>(
  effect: Effect.Effect<A, E, Alchemist.Services | import("effect/Scope").Scope>,
) => Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(Alchemist.layer())));
it("builds an offline plan without loading profile or API credentials", async () => {
  vi.stubEnv("CI", "true");
  vi.stubEnv("ALIBABA_CLOUD_ACCESS_KEY_ID", undefined);
  vi.stubEnv("ALIBABA_CLOUD_ACCESS_KEY_SECRET", undefined);
  const stack = Alchemy.Stack(
    "Offline",
    { providers: Aliyun.providers(), state: Alchemy.inMemoryState() },
    Aliyun.VPC.Vpc("Test", { cidrBlock: "10.0.0.0/16" }).pipe(Effect.asVoid),
  );
  try {
    const plan = await execute(Alchemist.plan({ stack, stage: "test", operation: "deploy" }));
    expect(plan.summary.create).toBe(1);
  } finally {
    vi.unstubAllEnvs();
  }
});
it("uses real Alchemy create, noop, update, drift repair, replacement and teardown", async () => {
  const cloud = await mockAlibabaCloud();
  const state = Alchemy.inMemoryState();
  const password = Redacted.make(randomUUID());
  const zone = "example.app";
  let revision = 1,
    storageGb = 20,
    protect = true;
  const stack = Alchemy.Stack(
    "Lifecycle",
    { providers: Aliyun.providers(cloud.credentials), state },
    Effect.gen(function* () {
      const change = revision >= 2,
        suffix = revision >= 3 ? "two" : "one",
        name = "demo-" + suffix;
      const description = "revision" + revision;
      const network = revision === 4 ? "10.2" : "10.0";
      const bucket = yield* Aliyun.OSS.Bucket("Bucket", {
        bucketName: "test-" + name,
        tags: { version: description },
        forceDestroy: true,
        cors: change
          ? []
          : [
              {
                allowedOrigins: ["https://app.invalid"],
                allowedMethods: ["GET"],
              },
            ],
        lifecycle: change ? [] : [{ id: "expire", prefix: "temp/", days: 5 }],
      });
      const vpc = yield* Aliyun.VPC.Vpc("Vpc", {
        name,
        description,
        cidrBlock: network + ".0.0/16",
      });
      const subnet = yield* Aliyun.VPC.VSwitch("Subnet", {
        name,
        description,
        vpcId: vpc.vpcId,
        cidrBlock: network + ".1.0/24",
        zoneId: "cn-hongkong-b",
      });
      const sg = yield* Aliyun.VPC.SecurityGroup("Group", {
        name,
        vpcId: vpc.vpcId,
        description,
        ingress: [
          {
            ipProtocol: "tcp",
            policy: change ? "accept" : "drop",
            portRange: change ? "443/443" : "80/80",
            sourceCidrIp: "10.0.0.0/16",
          },
        ],
      });
      const db = yield* Aliyun.RDS.ServerlessPostgres("Database", {
        vpcId: vpc.vpcId,
        vSwitchId: subnet.vSwitchId,
        zoneId: subnet.zoneId,
        username: "app",
        database: "app",
        password,
        storageGb,
        ssl: { enabled: !change },
        maxCapacity: change ? 4 : 2,
        switchForce: change,
        deletionProtection: protect,
        securityIps: [change ? network + ".1.0/24" : "10.0.0.0/16"],
      });
      const fn = yield* Aliyun.FC.Function("App", {
        functionName: name,
        runtime: "nodejs22",
        handler: "index.handler",
        tags: change ? { stage: "two" } : { legacy: "one", constructor: "v1" },
        memorySize: change ? 1024 : 512,
        code: { zipFile: Buffer.from(description).toString("base64") },
        environmentVariables: { SECRET: password, DB: db.connectionString },
        vpcConfig: {
          vpcId: vpc.vpcId,
          vSwitchIds: [subnet.vSwitchId],
          securityGroupId: sg.securityGroupId,
        },
      });
      yield* Aliyun.FC.Trigger("Http", {
        functionName: fn.functionName,
        triggerName: "http",
        triggerType: "http",
        authType: "jwt",
        jwtConfig: {
          JWKS: { keys: [] },
          TokenLookup: "header:Authorization:Bearer",
        },
        methods: change ? ["GET", "POST"] : ["GET"],
      });
      yield* Aliyun.FC.Trigger("Cron", {
        functionName: fn.functionName,
        triggerName: "schedule",
        triggerType: "timer",
        cronExpression: "0 0 1 * * *",
        payload: description,
      });
      const dns = yield* Aliyun.DNS.Record("Record", {
        name: name + "." + zone,
        value: fn.cnameTarget,
        type: "CNAME",
        ttl: change ? 1200 : 600,
      });
      const domain = yield* Aliyun.FC.CustomDomain("Domain", {
        domainName: dns.name,
        protocol: "HTTP",
        routeConfig: {
          routes: [{ path: change ? "/app/*" : "/*", functionName: fn.functionName }],
        },
      });

      const adapter = yield* Adapter.resolve(Aliyun.DNS.Adapter({ zone }));
      yield* adapter.records("Txt", {
        records: [{ name: "_acme-challenge." + zone, type: "TXT", value: description }],
      });
      yield* adapter.alias("Ip", {
        name: "a." + zone,
        target: { ipv4: ["192.0.2.1"] },
      });
      const aliases = yield* adapter.aliasSet("Aliases", {
        target: { hostname: domain.cnameTarget },
      });
      yield* aliases.bind("domain", { names: ["alias." + zone] });
      return {
        db: db.connectionString,
        endpoint: bucket.internalEndpoint,
        category: db.category,
        min: db.minCapacity,
        max: db.maxCapacity,
        storage: db.storageGb,
        switchForce: db.switchForce,
        ssl: db.sslEnabled,
      };
    }),
  );
  const plan = (operation: "deploy" | "destroy" = "deploy") =>
    Alchemist.plan({ stack, stage: "test", operation });
  const apply = (operation: "deploy" | "destroy" = "deploy") =>
    execute(
      Effect.gen(function* () {
        const p = yield* plan(operation);
        expect(JSON.stringify(p.resources)).not.toContain(Redacted.value(password));
        const outputs = yield* Alchemist.apply(p);
        return { summary: p.summary, outputs };
      }),
    );
  try {
    const first = await apply();
    expect(first.summary.create).toBe(13);
    expect(first.outputs).toMatchObject({
      category: "serverless_basic",
      min: 0.5,
      max: 2,
      storage: 20,
      ssl: true,
    });
    expect(Redacted.isRedacted(first.outputs?.db)).toBe(true);
    expect(cloud.dns.size).toBe(4);
    const fn = cloud.fc.get("/2023-03-30/functions/demo-one");
    expect(fn?.tags).toEqual([
      { Key: "legacy", Value: "one" },
      { Key: "constructor", Value: "v1" },
    ]);
    const http = cloud.fc.get("/2023-03-30/functions/demo-one/triggers/http");
    expect(JSON.parse(String(http?.triggerConfig))).toEqual({
      authType: "jwt",
      methods: ["GET"],
      authConfig: JSON.stringify({
        JWKS: { keys: [] },
        TokenLookup: "header:Authorization:Bearer",
      }),
    });
    expect(
      cloud.fc.get("/2023-03-30/functions/demo-one/triggers/schedule")?.httpTrigger,
    ).toBeNull();
    expect([...cloud.rules.values()][0].map((r) => r.Policy)).toEqual(["Drop"]);
    expect(cloud.actions.filter((x) => x === "GetCallerIdentity")).toHaveLength(1);
    expect((await apply()).summary.noop).toBe(13);
    const drift = () => execute(Alchemist.Drift.scan({ stack, stage: "test" }));
    expect((await drift()).resources.filter((x) => x.status !== "in-sync")).toEqual([]);
    for (const f of cloud.fc.values()) if (f.runtime) f.memorySize = 128;
    for (const r of cloud.dns.values()) if (r.Type === "TXT") r.Value = "drift";
    const scan = await drift();
    expect(
      scan.resources
        .filter((r) => r.status === "drifted")
        .map((r) => r.logicalId)
        .toSorted(),
    ).toEqual(["App", "Txt"]);
    await execute(
      Effect.gen(function* () {
        yield* Alchemist.Drift.execute(yield* Alchemist.Drift.scan({ stack, stage: "test" }));
      }),
    );
    expect(Alchemist.Drift.hasDrift(await drift())).toBe(false);
    cloud.settings.lagSpec = true;
    revision = 2;
    storageGb = 40;
    protect = false;
    const update = await apply();
    expect(update.summary.update).toBeGreaterThanOrEqual(11);
    expect(update.outputs).toMatchObject({
      category: "serverless_basic",
      min: 0.5,
      max: 4,
      storage: 40,
      switchForce: true,
      ssl: false,
    });
    expect(update.summary.replace).toBe(0);
    expect([...cloud.db.values()][0].SSLEnabled).toBe("off");
    expect([...cloud.rules.values()][0].map((r) => r.Policy)).toEqual(["Accept"]);
    expect(cloud.tagCalls).toEqual(
      expect.arrayContaining([
        {
          ResourceType: "function",
          ResourceId: ["acs:fc:cn-hongkong:123456:functions/demo-one"],
          TagKey: expect.arrayContaining(["legacy", "constructor"]),
        },
        {
          ResourceType: "FUNCTION",
          ResourceId: ["acs:fc:cn-hongkong:123456:functions/demo-one"],
          Tag: [{ Key: "stage", Value: "two" }],
        },
      ]),
    );
    const [disk, scaling] = cloud.specChanges;
    expect(cloud.specChanges).toHaveLength(2);
    expect(disk).toMatchObject({ DBInstanceStorage: "40", Direction: "Up" });
    expect(disk).not.toHaveProperty("ServerlessConfiguration");
    expect(scaling).not.toHaveProperty("DBInstanceStorage");
    expect(JSON.parse(scaling.ServerlessConfiguration)).toMatchObject({
      MaxCapacity: 4,
      SwitchForce: true,
    });
    const spec = cloud.actions.indexOf("ModifyDBInstanceSpec");
    expect(
      cloud.actions
        .slice(spec)
        .filter((a) => a.includes("DBInstance"))
        .slice(0, 7),
    ).toEqual([
      "ModifyDBInstanceSpec",
      "DescribeDBInstanceAttribute",
      "DescribeDBInstanceAttribute",
      "ModifyDBInstanceSpec",
      "DescribeDBInstanceAttribute",
      "DescribeDBInstanceAttribute",
      "DescribeDBInstanceSSL",
    ]);
    expect(cloud.actions).toEqual(
      expect.arrayContaining([
        "RevokeSecurityGroup",
        "ModifyDBInstanceSpec",
        "UpdateDomainRecord",
        "UpdateCustomDomain",
        "UpdateTrigger",
        "UpdateFunction",
        "ModifyVpcAttribute",
        "ModifyVSwitchAttribute",
      ]),
    );
    expect(cloud.buckets.get("test-demo-one")?.config.has("cors")).toBe(false);
    storageGb = 20;
    await expect(execute(plan())).rejects.toThrow(/shrinking storage/);
    storageGb = 40;
    const previous = cloud.buckets.get("test-demo-one");
    previous?.objects.set("escape&<", "fixture");
    revision = 3;
    expect((await apply()).summary.replace).toBeGreaterThanOrEqual(4);
    expect(cloud.buckets.has("test-demo-one")).toBe(false);
    expect((await apply()).summary.noop).toBe(13);
    const [before] = cloud.db.keys();
    revision = 4;
    expect((await apply()).summary.replace).toBe(4);
    expect(cloud.db.has(before)).toBe(false);
    expect(cloud.db.size).toBe(1);
    expect((await apply()).summary.noop).toBe(13);
    await apply("destroy");
    expect(
      cloud.fc.size + cloud.dns.size + cloud.buckets.size + cloud.db.size + cloud.net.size,
    ).toBe(0);
  } finally {
    cloud.close();
  }
}, 30000);

it("blocks protected deletion before sending DeleteDBInstance", async () => {
  const cloud = await mockAlibabaCloud();
  const stack = Alchemy.Stack(
    "Protected",
    {
      providers: Aliyun.providers(cloud.credentials),
      state: Alchemy.inMemoryState(),
    },
    Aliyun.RDS.ServerlessPostgres("Protected", {
      vpcId: "vpc",
      vSwitchId: "vsw",
      zoneId: "zone",
      securityIps: ["10.0.0.0/16"],
      database: "test",
      username: "app",
      password: Redacted.make(randomUUID()),
    }).pipe(Effect.asVoid),
  );
  const run = (operation: "deploy" | "destroy") =>
    execute(
      Alchemist.plan({ stack, operation, stage: "test" }).pipe(Effect.flatMap(Alchemist.apply)),
    );
  try {
    await run("deploy");
    await expect(run("destroy")).rejects.toThrow();
    expect(cloud.actions).not.toContain("DeleteDBInstance");
  } finally {
    cloud.close();
  }
});

it("requires explicit adoption of existing resources", async () => {
  const cloud = await mockAlibabaCloud();
  const stack = () =>
    Alchemy.Stack(
      "Adoption",
      {
        providers: Aliyun.providers(cloud.credentials),
        state: Alchemy.inMemoryState(),
      },
      Aliyun.OSS.Bucket("Existing", { bucketName: "shared-fixture" }).pipe(Effect.asVoid),
    );
  const run = (adopt = false) =>
    execute(
      Alchemist.plan({
        stack: stack(),
        stage: "test",
        operation: "deploy",
        adopt,
      }).pipe(Effect.flatMap(Alchemist.apply)),
    );
  try {
    await run();
    await expect(run()).rejects.toThrow();
    await run(true);
    expect(cloud.buckets.size).toBe(1);
  } finally {
    cloud.close();
  }
});

it("retries throttling, never retries permanent errors and rejects unsafe conditional state stores", async () => {
  const cloud = await mockAlibabaCloud();
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* Aliyun.AliyunEnvironment;
        expect(cloud.actions).toEqual([]);
        const c = yield* client();
        cloud.faults.set("GetCallerIdentity", [429, { status: 400, code: "Throttling.Test" }]);
        expect(yield* c.accountId).toBe("123456");
        expect(yield* c.accountId).toBe("123456");
        expect(cloud.actions).toHaveLength(3);
        for (const status of [400, 401, 403, 404, 409]) {
          cloud.faults.set("DescribeDomains", [status]);
          const err = yield* Effect.flip(c.rpc("alidns", "DescribeDomains", {}, z.unknown()));
          expect(err).toMatchObject({ status });
        }
        expect(cloud.actions).toHaveLength(8);
        const b = "test-conditional";
        yield* Aliyun.OSS.configureBucket(c, b, {}, true);
        const store = Aliyun.bucketObjects(c, b);
        yield* Aliyun.verifyConditions(store, "test");
        const original = yield* store.write("cas", "base", { ifAbsent: true });
        if (!original) throw Error("Expected initial state version");
        const writes = yield* Effect.all(
          ["one", "two"].map((body) =>
            store
              .write("cas", body, { ifVersion: original })
              .pipe(
                Effect.catchTag("StateStoreError", (e) =>
                  e.message.includes("Another writer") ? Effect.succeed(undefined) : Effect.fail(e),
                ),
              ),
          ),
          { concurrency: 2 },
        );
        expect(writes.filter(Boolean)).toHaveLength(1);
        yield* store.delete("cas", original);
        expect(yield* store.read("cas")).toBeDefined();
        for (let i = 0; i < 8; i++) yield* store.write("test/" + i + "/key", "data");
        expect(yield* store.listChildren("test/")).toHaveLength(8);
        yield* store.deleteMany(yield* store.listKeys("test/"));
        expect(yield* store.listKeys("test/")).toEqual([]);
        cloud.settings.ignoreConditions = true;
        expect((yield* Effect.flip(Aliyun.verifyConditions(store, "test"))).message).toContain(
          "conditional",
        );
      }).pipe(
        Effect.provide(Aliyun.AliyunEnvironment.layer(cloud.credentials)),
        Effect.provide(FetchHttpClient.layer),
      ),
    );
  } finally {
    cloud.close();
  }
});
