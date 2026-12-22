import { describe, expect, it } from "vitest";
import { Effect, Redacted } from "effect";
import * as Aliyun from "../src/index.ts";
import { adopting, byHand, formsOf, network, rightAfter, zoneId } from "./network.ts";
import { failure, inCloud, lost, type World } from "./world.ts";

const { KVStore } = Aliyun;
const PASSWORD = "Pass+word_1";
type Change = Partial<Aliyun.KVStore.InstanceProps> & { in?: "one" | "two" };
const cacheWith = ({ in: where = "one", ...change }: Change = {}) =>
  Effect.gen(function* () {
    const net = yield* network;
    return yield* KVStore.Instance("Cache", {
      name: "cache",
      vpcId: net.vpcId,
      vSwitchId: net[where],
      zoneId,
      instanceClass: "redis.shard.small.2.ce",
      password: Redacted.make(PASSWORD),
      securityIps: ["10.0.0.0/16"],
      deletionProtection: false,
      ...change,
    });
  });
const cachesIn = (w: World) => [...w.cloud.services.caches.values()];
const rowIn = (w: World) => cachesIn(w)[0] ?? {};
const urlOf = (outputs: unknown) =>
  Redacted.value((outputs as { connectionString: Redacted.Redacted<string> }).connectionString);
/** The operations that change an instance, in order. */
const changes = (w: World, since: number) =>
  w.cloud.actions.slice(since).filter((action) => /^(Create|Modify|Reset|Delete)/.test(action));

/** Somebody else makes an instance in the first switch of the network. */
const makeByHand = (w: World) => {
  const vswitch = [...w.cloud.net.values()].find((row) => row.CidrBlock === "10.0.1.0/24");
  const form = {
    VpcId: String(vswitch?.VpcId),
    VSwitchId: String(vswitch?.VSwitchId),
    ZoneId: zoneId,
    NetworkType: "VPC",
    InstanceType: "Redis",
    InstanceClass: "redis.shard.small.2.ce",
    EngineVersion: "7.0",
    Password: "Unknown_1",
  };
  byHand(w, "CreateInstance", form, "kvstore");
};

describe("KVStore.Instance", () => {
  it(
    "is created in its VPC, changes in place and goes",
    inCloud(async (w) => {
      let change: Change = {};
      const stack = Effect.suspend(() => cacheWith(change));
      const created = formsOf(w, "CreateInstance");
      const { outputs } = await w.deploy(stack);
      expect(outputs).toMatchObject({
        instanceId: "r-1",
        arn: "acs:kvstore:cn-hongkong:123456:instance/r-1",
        host: "r-1.redis.rds.aliyuncs.com",
        port: 6379,
        region: "cn-hongkong",
        name: "cache",
        zoneId,
        engineVersion: "7.0",
        instanceClass: "redis.shard.small.2.ce",
        shardCount: 1,
        sslEnabled: false,
        deletionProtection: false,
        status: "Normal",
      });
      expect(urlOf(outputs)).toBe("redis://:Pass%2Bword_1@r-1.redis.rds.aliyuncs.com:6379");
      expect(JSON.stringify(outputs)).not.toContain("Pass");
      expect(created).toMatchObject([
        { NetworkType: "VPC", ChargeType: "PostPaid", InstanceType: "Redis", Port: "6379" },
      ]);
      expect(rowIn(w).securityIps).toEqual({ default: "10.0.0.0/16" });
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 4 });
      expect(await w.drifted(stack)).toEqual([]);

      const step = async (next: Change) => {
        const since = w.cloud.actions.length;
        change = { ...change, ...next };
        const { summary, outputs: now } = await w.deploy(stack);
        expect(summary).toMatchObject({ update: 1 });
        expect(now).toMatchObject({ instanceId: "r-1" });
        return { now, done: changes(w, since) };
      };
      const specs = formsOf(w, "ModifyInstanceSpec");
      const larger = await step({ instanceClass: "redis.shard.mid.2.ce", shardCount: 2 });
      expect(larger.done).toEqual(["ModifyInstanceSpec"]);
      expect(larger.now).toMatchObject({ instanceClass: "redis.shard.mid.2.ce", shardCount: 2 });
      await step({ shardCount: 3, forceUpgrade: "true" as unknown as boolean });
      await step({ shardCount: 4, forceUpgrade: true });
      expect(specs.map((form) => form.ForceUpgrade)).toEqual(["false", "false", "true"]);

      // An allowlist that only looks different is the same.
      expect((await step({ securityIps: ["10.0.0.0/16", " 10.0.0.0/16"] })).done).toEqual([]);
      expect((await step({ securityIps: ["10.0.2.0/24", "10.0.1.7"] })).done).toEqual([
        "ModifySecurityIps",
      ]);
      expect(rowIn(w).securityIps).toEqual({ default: "10.0.1.7,10.0.2.0/24" });

      const encrypted = await step({ ssl: { enabled: true } });
      expect(encrypted.done).toEqual(["ModifyInstanceSSL"]);
      expect(urlOf(encrypted.now)).toMatch(/^rediss:/);
      expect((await step({ ssl: { enabled: "yes" as unknown as boolean } })).now).toMatchObject({
        sslEnabled: false,
      });

      const rotated = await step({ password: Redacted.make("Another_1") });
      expect(rotated.done).toEqual(["ResetAccountPassword"]);
      expect(rowIn(w).passwords).toEqual({ "r-1": "Another_1" });
      expect(urlOf(rotated.now)).toContain(":Another_1@");

      expect((await step({ name: "store", deletionProtection: true })).done).toEqual([
        "ModifyInstanceAttribute",
      ]);
      expect(rowIn(w)).toMatchObject({ InstanceName: "store", InstanceReleaseProtection: true });
      expect((await step({ deletionProtection: false })).done).toEqual(["ModifyInstanceAttribute"]);
      await w.destroy(stack);
      expect([w.cloud.net.size, cachesIn(w)]).toEqual([0, []]);
    }),
    30_000,
  );
  it(
    "passes on every option of a new instance",
    inCloud(async (w) => {
      const created = formsOf(w, "CreateInstance");
      const { outputs } = await w.deploy(
        cacheWith({
          engineVersion: "8.1",
          nodeType: "STAND_ALONE",
          port: 6380,
          secondaryZoneId: "cn-hongkong-c",
          shardCount: 2,
          ssl: { enabled: true },
        }),
      );
      expect(created).toMatchObject([
        {
          EngineVersion: "8.1",
          NodeType: "STAND_ALONE",
          Port: "6380",
          SecondaryZoneId: "cn-hongkong-c",
          ShardCount: "2",
          Password: PASSWORD,
        },
      ]);
      expect(urlOf(outputs)).toBe("rediss://:Pass%2Bword_1@r-1.redis.rds.aliyuncs.com:6380");
    }),
  );
  it(
    "is neither replaced nor deleted before a deployment lifts its protection",
    inCloud(async (w) => {
      // Only a literal false lifts it.
      for (const deletionProtection of [undefined, true, "false" as unknown as boolean]) {
        const stack = cacheWith({ deletionProtection });
        await w.deploy(stack);
        expect(rowIn(w).InstanceReleaseProtection).toBe(true);
        await expect(w.destroy(stack)).rejects.toThrow(/Deploy deletionProtection: false before/);
        for (const change of [{ in: "two" }, { port: 6380 }, { engineVersion: "6.0" }] as const)
          expect(await failure(w, cacheWith({ ...change, deletionProtection: false }))).toContain(
            "before replacing this instance, which loses its data",
          );
      }
      expect([w.count("DeleteInstance"), w.count("CreateInstance")]).toEqual([0, 1]);
      await w.deploy(cacheWith());
      // Somebody protects it by hand, and this deployment has not seen that.
      rowIn(w).InstanceReleaseProtection = true;
      await expect(w.destroy(cacheWith())).rejects.toThrow(/InstanceReleaseProtection/);
      rowIn(w).InstanceReleaseProtection = false;
      // That destroy did get rid of the other switch.
      await w.deploy(cacheWith());
      expect((await w.deploy(cacheWith({ in: "two", port: 6380 }))).summary).toMatchObject({
        replace: 1,
      });
      expect(cachesIn(w)).toMatchObject([{ InstanceId: "r-2", Port: 6380 }]);
      await w.destroy(cacheWith());
      expect(cachesIn(w)).toEqual([]);
    }),
  );
  it(
    "is found again by its tag when nobody heard of its creation",
    inCloud(async (w) => {
      w.cloud.services.settings.pageSize = 1;
      w.cloud.faults.set("CreateInstance", [lost, lost, lost, lost, lost]);
      expect(await failure(w, cacheWith())).toContain("InternalError");
      expect(cachesIn(w)).toMatchObject([{ InstanceId: "r-1" }]);
      // Its password is set again, because state does not tell which one it has.
      const since = w.cloud.actions.length;
      await w.deploy(cacheWith({ password: Redacted.make("Another_1") }));
      expect(changes(w, since)).toEqual(["ModifySecurityIps", "ResetAccountPassword"]);
      expect(cachesIn(w)).toMatchObject([{ InstanceId: "r-1", passwords: { "r-1": "Another_1" } }]);
      await w.destroy(cacheWith());

      w.cloud.faults.set("ModifySecurityIps", [{ status: 403, code: "Forbidden" }]);
      expect(await failure(w, cacheWith())).toContain("Forbidden");
      expect(cachesIn(w)).toHaveLength(1);
      await w.destroy(cacheWith());
      expect([w.cloud.net.size, cachesIn(w)]).toEqual([0, []]);
    }),
  );
  it(
    "keeps its protection when its create stopped halfway",
    inCloud(async (w) => {
      const stack = cacheWith({ deletionProtection: undefined });
      w.cloud.faults.set("ModifySecurityIps", [{ status: 403, code: "Forbidden" }]);
      expect(await failure(w, stack)).toContain("Forbidden");
      await expect(w.destroy(stack)).rejects.toThrow(/Deploy deletionProtection: false/);
      expect(cachesIn(w)).toHaveLength(1);
      await w.deploy(cacheWith());
      await w.destroy(cacheWith());
      expect(cachesIn(w)).toEqual([]);
    }),
  );
  it(
    "waits while the instance is built, and while it works on another change",
    inCloud(async (w) => {
      w.cloud.services.settings.pendingReads = 1;
      const busy = { status: 400, code: "IncorrectDBInstanceState" };
      w.cloud.faults.set("ModifySecurityIps", [busy, { status: 400, code: "Task.Conflict" }]);
      expect((await w.deploy(cacheWith())).outputs).toMatchObject({
        host: "r-1.redis.rds.aliyuncs.com",
        status: "Normal",
      });
      expect(w.count("ModifySecurityIps")).toBe(3);
      w.cloud.faults.set("DeleteInstance", [busy]);
      await w.destroy(cacheWith());
      expect(cachesIn(w)).toEqual([]);
    }),
    60_000,
  );
  it(
    "does not repeat a change whose answer got lost",
    inCloud(async (w) => {
      await w.deploy(cacheWith());
      const unclear = { status: 503, code: "Throttling" };
      const steps: [string, Change][] = [
        ["ModifySecurityIps", { securityIps: ["10.0.3.0/24"] }],
        ["ModifyInstanceSSL", { ssl: { enabled: true } }],
        ["ResetAccountPassword", { password: Redacted.make("Another_1") }],
        ["ModifyInstanceAttribute", { name: "other" }],
      ];
      for (const [action, change] of steps) {
        const before = w.count(action);
        w.cloud.faults.set(action, [unclear]);
        expect(await failure(w, cacheWith(change))).toContain("503");
        expect(w.count(action)).toBe(before + 1);
        await w.deploy(cacheWith(change));
        await w.deploy(cacheWith());
      }
    }),
  );
  it(
    "is taken over only when told to, and only the one that was asked for",
    inCloud(async (w) => {
      await w.deploy(network);
      makeByHand(w);
      const adopt = (change: Change = {}) => cacheWith({ adoptId: "r-1", ...change });
      expect(await failure(w, adopt())).toContain("not owned");
      expect(rowIn(w).passwords).toEqual({ "r-1": "Unknown_1" });
      const wrong: [Change, string][] = [
        [{ in: "two" }, "must exist in the requested VPC and switch"],
        [{ adoptId: "r-9" }, "must exist in the requested VPC and switch"],
        [{ engineVersion: "6.0" }, "has the engineVersion 7.0, which cannot change"],
      ];
      for (const [change, problem] of wrong)
        expect(await adopting(w, adopt(change))).toContain(problem);
      rowIn(w).ChargeType = "PrePaid";
      expect(await adopting(w, adopt())).toContain("is a subscription");
      rowIn(w).ChargeType = "PostPaid";
      expect((await w.adopt(adopt())).outputs).toMatchObject({ instanceId: "r-1", name: "cache" });
      expect(rowIn(w).passwords).toEqual({ "r-1": PASSWORD });
      expect(w.count("CreateInstance")).toBe(0);
      await w.destroy(adopt());
      expect(cachesIn(w)).toEqual([]);
    }),
  );
  it(
    "does not take over an instance that only appears after the look for it",
    inCloud(async (w) => {
      await w.deploy(network);
      const since = w.cloud.actions.length;
      rightAfter(
        w,
        (action) => action === "DescribeInstanceAttribute",
        () => makeByHand(w),
      );
      const stack = cacheWith({ adoptId: "r-1" });
      expect(await failure(w, stack)).toContain("r-1 is already there, and this resource did not");
      const row = structuredClone(rowIn(w));
      expect(row).toMatchObject({ InstanceName: "", passwords: { "r-1": "Unknown_1" } });
      // The next look finds it, and leaves the decision to the user.
      expect(await failure(w, stack)).toContain("not owned");
      expect(rowIn(w)).toEqual(row);
      expect(changes(w, since)).toEqual([]);
      expect((await w.adopt(stack)).outputs).toMatchObject({ instanceId: "r-1", name: "cache" });
      expect(w.count("CreateInstance")).toBe(0);
    }),
  );
  it(
    "reads TLS as off where an instance does not have it",
    inCloud(async (w) => {
      w.cloud.faults.set("DescribeInstanceSSL", [{ status: 400, code: "IncorrectEngineVersion" }]);
      await w.deploy(cacheWith());
      expect(w.count("ModifyInstanceSSL")).toBe(0);
      w.cloud.faults.set("DescribeInstanceSSL", [{ status: 403, code: "Forbidden" }]);
      expect(await failure(w, cacheWith({ name: "other" }))).toContain("Forbidden");
    }),
  );
  it(
    "says that it is gone, and is not made anew behind the back of the stack",
    inCloud(async (w) => {
      await w.deploy(cacheWith());
      w.cloud.services.caches.clear();
      expect(await failure(w, cacheWith({ name: "other" }))).toContain(
        "The KVStore instance r-1 does not exist any more",
      );
      await w.destroy(cacheWith());
      expect(w.count("DeleteInstance")).toBe(0);
    }),
  );
  it(
    "refuses props that Alibaba Cloud does not take, before it creates anything",
    inCloud(async (w) => {
      const wrong: [Change, string][] = [
        [{ password: Redacted.make("short_1") }, "8 to 32 characters"],
        [{ password: Redacted.make("onlylowercase1") }, "three of upper case"],
        [{ password: Redacted.make("White space_1") }, "The password of a KVStore instance"],
        [{ securityIps: [] as unknown as [string] }, "and not every address"],
        [{ securityIps: ["0.0.0.0/0"] }, "and not every address"],
        [{ securityIps: ["10.0.0.0/16", "9.9.9.9/0"] }, "and not every address"],
        [{ securityIps: ["localhost"] }, "IPv4 addresses or ranges"],
        [{ name: "1st" }, "2 to 80 characters and starts with a letter"],
        [{ name: "a@b" }, "2 to 80 characters and starts with a letter"],
        [{ shardCount: 0 }, "positive whole number"],
        [{ shardCount: 1.5 }, "positive whole number"],
        [{ port: 0 }, "from 1 to 65535"],
        [{ port: 65536 }, "from 1 to 65535"],
      ];
      for (const [change, problem] of wrong)
        expect(await failure(w, cacheWith(change))).toContain(problem);
      expect(w.count("CreateInstance")).toBe(0);
      expect(await failure(w, cacheWith(wrong[0][0]))).not.toContain("short_1");
    }),
  );
});
