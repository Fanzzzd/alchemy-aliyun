import { describe, expect, it } from "vitest";
import * as Alchemy from "alchemy";
import * as Alchemist from "alchemy/Alchemist";
import { Effect, Layer, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import { randomUUID } from "node:crypto";
import * as Aliyun from "../src/index.ts";
import { execute, inCloud, type World } from "./world.ts";

const { bootstrap, status, teardown } = Aliyun.Alchemist.stateLifecycle;
const NAME = "alchemy-state-123456-cn-hongkong";
const location = { bucketName: NAME, region: "cn-hongkong", prefix: "" };
const run = <A, E>(w: World, program: Effect.Effect<A, E, Aliyun.AliyunEnvironment>) =>
  Effect.runPromise(
    program.pipe(
      Effect.provide(
        Aliyun.AliyunEnvironment.layer(w.cloud.credentials).pipe(
          Layer.provide(FetchHttpClient.layer),
        ),
      ),
    ),
  );
const RECORD = "__alchemy_aliyun_store__.json";
const deployStack = (
  w: World,
  options: Pick<Aliyun.StateOptions, "autoBootstrap" | "encryption" | "prefix"> = {},
) => {
  const stack = Alchemy.Stack(
    "App",
    {
      providers: Aliyun.providers(w.cloud.credentials),
      state: Aliyun.state({
        credentials: w.cloud.credentials,
        encryption: Redacted.make(randomUUID()),
        ...options,
      }),
    },
    Effect.gen(function* () {
      yield* Aliyun.VPC.Vpc("Network", { cidrBlock: "10.0.0.0/16" });
      const user = yield* Aliyun.RAM.User("Robot");
      yield* Aliyun.RAM.AccessKey("Key", { userName: user.userName });
    }),
  );
  return execute(
    Alchemist.plan({ stack, stage: "test", operation: "deploy" }).pipe(
      Effect.flatMap(Alchemist.apply),
    ),
  );
};

describe("stateLifecycle", () => {
  it(
    "creates a private, encrypted bucket that state then uses, and removes it",
    inCloud(async (w) => {
      expect(await run(w, status())).toEqual({
        store: "oss",
        location,
        exists: false,
        owned: false,
        initialized: false,
        objects: 0,
        mutexes: 0,
        versioning: "Disabled",
        encryption: "None",
        blockPublicAccess: false,
      });
      expect(await run(w, teardown())).toEqual({ deleted: [] });
      expect(await run(w, bootstrap())).toEqual({ status: "created", store: "oss", location });
      const bucket = w.cloud.buckets.get(NAME);
      expect(bucket?.acl).toBe("private");
      expect(await run(w, status())).toMatchObject({
        exists: true,
        owned: true,
        initialized: false,
        objects: 0,
        encryption: "AES256",
        blockPublicAccess: true,
      });
      await deployStack(w);
      const before = w.cloud.objectActions.length;
      const report = await run(w, status());
      expect(report).toMatchObject({ initialized: true, owned: true, mutexes: 0 });
      // Everything but the record that the bucket is ours.
      expect(report.objects).toBe(Number(bucket?.objects.size) - 1);
      // Status writes nothing.
      expect(w.cloud.objectActions.slice(before).filter((a) => !a.endsWith(".GET"))).toEqual([]);
      expect(await run(w, teardown())).toEqual({
        deleted: [`oss://${NAME}/ (${report.objects} objects)`, "oss://" + NAME],
      });
      expect(w.cloud.buckets.size).toBe(0);
    }),
  );
  it(
    "keeps the settings of an existing bucket unless forced",
    inCloud(async (w) => {
      await run(w, bootstrap());
      const config = w.cloud.buckets.get(NAME)?.config;
      config?.delete("publicAccessBlock");
      expect((await run(w, bootstrap())).status).toBe("adopted");
      expect(config?.has("publicAccessBlock")).toBe(false);
      expect((await run(w, bootstrap({ force: true }))).status).toBe("redeployed");
      expect(config?.get("publicAccessBlock")).toContain("true");
    }),
  );
  it(
    "refuses a bucket whose lock would not hold",
    inCloud(async (w) => {
      await run(w, bootstrap({ bucketName: "shared-state" }));
      const bucket = w.cloud.buckets.get("shared-state");
      if (!bucket) throw Error("No bucket");
      bucket.versioning = "Enabled";
      await expect(run(w, bootstrap({ bucketName: "shared-state" }))).rejects.toThrow(/versioning/);
      expect(await run(w, status({ bucketName: "shared-state" }))).toMatchObject({
        versioning: "Enabled",
      });
      bucket.location = "oss-cn-shanghai";
      await expect(run(w, status({ bucketName: "shared-state" }))).rejects.toThrow(
        /is in oss-cn-shanghai, not in cn-hongkong/,
      );
    }),
  );
});

describe("teardown", () => {
  /** A bucket somebody made for something else, under the name state would use. */
  const makeBucket = (w: World, objects: Record<string, string> = {}) => {
    const bucket = {
      config: new Map(),
      objects: new Map(Object.entries(objects)),
      stored: new Map(),
      versions: new Map(),
      acl: "private",
      storage: "Standard",
      redundancy: "LRS",
    };
    w.cloud.buckets.set(NAME, bucket);
    return bucket;
  };
  const objectsOf = (w: World) => {
    const objects = w.cloud.buckets.get(NAME)?.objects;
    if (!objects) throw Error("No bucket");
    return objects;
  };
  /** Teardown fails, and neither deletes nor changes anything. */
  const refuses = async (w: World, message: RegExp, options?: Parameters<typeof teardown>[0]) => {
    const before = new Map(objectsOf(w));
    await expect(run(w, teardown(options))).rejects.toThrow(message);
    expect(objectsOf(w)).toEqual(before);
  };

  it(
    "refuses a bucket nothing says it set up, even an empty one",
    inCloud(async (w) => {
      makeBucket(w);
      expect(await run(w, status())).toMatchObject({ exists: true, owned: false });
      await refuses(w, /Nothing records that .* is a state bucket\. Run bootstrap/);
      expect(await run(w, teardown({ force: true }))).toEqual({ deleted: ["oss://" + NAME] });
      expect(w.cloud.buckets.size).toBe(0);
    }),
  );
  it.each<unknown>(["false", "true", "0", 1, {}])(
    "takes %j as force for no more than a missing force",
    (value) =>
      inCloud(async (w) => {
        const force = value as boolean;
        // Not a state bucket at all.
        makeBucket(w, { "private.csv": "name,salary" });
        await refuses(w, /Nothing records/, { force });
        // A state bucket with somebody's file in it.
        w.cloud.buckets.clear();
        await run(w, bootstrap());
        objectsOf(w).set("private.csv", "name,salary");
        await refuses(w, /holds private\.csv/, { force });
        // Bootstrap keeps the settings of the bucket.
        const config = w.cloud.buckets.get(NAME)?.config;
        config?.delete("publicAccessBlock");
        expect((await run(w, bootstrap({ force }))).status).toBe("adopted");
        expect(config?.has("publicAccessBlock")).toBe(false);
      })(),
  );
  it(
    "refuses a bucket that only has Alchemy's format file",
    inCloud(async (w) => {
      // What a copy of a state bucket, or a bucket of a colleague, looks like.
      makeBucket(w, { "__alchemy_store__.json": '{"format":1}', "reports/2026/q1.json": "{}" });
      await refuses(w, /Nothing records/);
    }),
  );
  it(
    "refuses a record that is about another bucket or prefix, or in a newer format",
    inCloud(async (w) => {
      const record = {
        managedBy: "alchemy-aliyun",
        formatVersion: 1,
        bucketName: NAME,
        prefix: "",
      };
      const bucket = makeBucket(w);
      for (const change of [
        { bucketName: "alchemy-state-654321-cn-hongkong" },
        { prefix: "team/" },
        { managedBy: "someone-else" },
        { formatVersion: "1" },
      ]) {
        bucket.objects.set(RECORD, JSON.stringify({ ...record, ...change }));
        expect(await run(w, status())).toMatchObject({ owned: false });
        await refuses(w, /Nothing records/);
      }
      bucket.objects.set(RECORD, "not JSON");
      await refuses(w, /Nothing records/);
      // Bootstrap does not write over a file it does not understand.
      await expect(run(w, bootstrap())).rejects.toThrow(/is not a record of this state bucket/);
      expect(bucket.objects.get(RECORD)).toBe("not JSON");

      bucket.objects.set(RECORD, JSON.stringify({ ...record, formatVersion: 2 }));
      await refuses(w, /has format 2, and this version of alchemy-aliyun knows format 1/);
      await expect(run(w, bootstrap())).rejects.toThrow(/Upgrade it first/);
      bucket.objects.set(RECORD, JSON.stringify(record));
      expect((await run(w, teardown())).deleted).toEqual(["oss://" + NAME]);
    }),
  );
  it.each<[string, string]>([
    ["notes.txt", "hello"],
    ["reports/2026/q1.json", '{"total":1}'],
    ["reports/2026/q1.json", '{"fqn":"q2","status":"created","resourceType":"A"}'],
    ["reports/2026/q1.json", '{"fqn":"q1","status":"created"}'],
    ["reports/2026/q1.json", "not JSON"],
    ["reports/2026/deep/q1.json", '{"fqn":"q1","status":"created","resourceType":"A"}'],
    ["reports/2026/__lease__.json", '{"holder":"me"}'],
    ["reports/2026/__stack_output__.json", "not JSON"],
    [".probe-notes", "first"],
    [".probe-6f9a8a3c-1f0e-4f0a-9d5e-2b7a5a1c9d11", "My notes about the probe"],
    ["__alchemy_store__.json", '{"format":99}'],
  ])("refuses a state bucket that also holds %s with %s", (key, body) =>
    inCloud(async (w) => {
      await run(w, bootstrap());
      await deployStack(w);
      objectsOf(w).set(key, body);
      await refuses(w, new RegExp(`holds ${key}, which this version does not know`));
      expect((await run(w, teardown({ force: true }))).deleted).toHaveLength(2);
      expect(w.cloud.buckets.size).toBe(0);
    })(),
  );
  it(
    "deletes everything that is state, encrypted or not",
    inCloud(async (w) => {
      await run(w, bootstrap());
      await deployStack(w);
      const objects = objectsOf(w);
      const sealed = [...objects.values()].filter((body) => body.startsWith("alchemy:sealed:"));
      expect(sealed).toHaveLength(1);
      const uuid = "6f9a8a3c-1f0e-4f0a-9d5e-2b7a5a1c9d11";
      for (const [key, body] of Object.entries({
        "App/prod/Site__Uploads.json":
          '{"fqn":"Site/Uploads","status":"created","resourceType":"Aliyun.OSS.Bucket"}',
        "App/prod/Nightly.json": '{"fqn":"Nightly","status":"ran","actionType":"Nightly"}',
        "App/prod/__stack_output__.json": "null",
        "App/prod/__lease__.json": '{"token":"old","expiresAt":1}',
        [`.probe-${uuid}`]: "first",
        [`alchemy/.probe-${uuid}`]: "stale",
      }))
        objects.set(key, body);
      const count = objects.size - 1;
      const { deleted } = await run(w, teardown());
      expect(deleted).toEqual([`oss://${NAME}/ (${count} objects)`, "oss://" + NAME]);
      expect(w.cloud.buckets.size).toBe(0);
    }),
  );
  it(
    "refuses while a write or a deployment is in progress",
    inCloud(async (w) => {
      await run(w, bootstrap());
      await deployStack(w);
      const objects = objectsOf(w);
      const { objects: count } = await run(w, status());
      objects.set(".alchemy-mutex/abandoned", "1");
      expect(await run(w, status())).toMatchObject({ mutexes: 1, objects: count });
      await refuses(w, /abandoned mutex/);
      objects.delete(".alchemy-mutex/abandoned");
      const lease = { token: "deploying", expiresAt: Date.now() + 60_000 };
      objects.set("App/test/__lease__.json", JSON.stringify(lease));
      await refuses(w, /A deployment holds the lease App\/test\/__lease__\.json/);
      expect((await run(w, teardown({ force: true }))).deleted).toHaveLength(2);
    }),
  );
  it(
    "keeps to its prefix",
    inCloud(async (w) => {
      await run(w, bootstrap({ prefix: "team" }));
      await deployStack(w, { prefix: "team/" });
      expect(objectsOf(w).has("team/" + RECORD)).toBe(true);
      expect(await run(w, status())).toMatchObject({ owned: false, initialized: false });
      expect(await run(w, status({ prefix: "team/" }))).toMatchObject({
        owned: true,
        initialized: true,
      });
      await refuses(w, /Nothing records/);
      // Two teams in one bucket: neither may take the other's state with it.
      await run(w, bootstrap({ prefix: "other" }));
      await refuses(w, /holds other\//, { prefix: "team" });
      await refuses(w, /holds team\//, { prefix: "other" });
      objectsOf(w).delete("other/" + RECORD);
      expect((await run(w, teardown({ prefix: "team" }))).deleted).toHaveLength(2);
    }),
  );
  it(
    "can run again after the bucket could not be deleted",
    inCloud(async (w) => {
      await run(w, bootstrap());
      await deployStack(w);
      const bucket = w.cloud.buckets.get(NAME);
      // Another writer adds an object after the check. OSS then refuses to delete the bucket.
      bucket?.versions.set("late", []);
      await expect(run(w, teardown())).rejects.toThrow(/is not empty/);
      expect([...objectsOf(w).keys()]).toEqual([RECORD]);
      bucket?.versions.clear();
      expect(await run(w, teardown())).toEqual({ deleted: ["oss://" + NAME] });
    }),
  );
  it(
    "makes no bucket for an autoBootstrap that is not true",
    inCloud(async (w) => {
      const autoBootstrap = "false" as unknown as boolean;
      await expect(deployStack(w, { autoBootstrap })).rejects.toThrow(/NoSuchBucket/);
      expect(w.cloud.buckets.size).toBe(0);
    }),
  );
  it(
    "takes down a bucket that autoBootstrap made, and not one it found",
    inCloud(async (w) => {
      await deployStack(w, { autoBootstrap: true });
      expect(await run(w, status())).toMatchObject({ owned: true, initialized: true });
      expect((await run(w, teardown())).deleted).toHaveLength(2);
      makeBucket(w);
      await deployStack(w, { autoBootstrap: true });
      expect(await run(w, status())).toMatchObject({ owned: false, initialized: true });
      await refuses(w, /Nothing records/);
      // Bootstrap is how the owner says that the bucket is for state.
      expect((await run(w, bootstrap())).status).toBe("adopted");
      expect((await run(w, teardown())).deleted).toHaveLength(2);
    }),
  );
});
