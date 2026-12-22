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
const deployStack = (w: World) => {
  const stack = Alchemy.Stack(
    "App",
    {
      providers: Aliyun.providers(w.cloud.credentials),
      state: Aliyun.state({
        credentials: w.cloud.credentials,
        encryption: Redacted.make(randomUUID()),
      }),
    },
    Aliyun.VPC.Vpc("Network", { cidrBlock: "10.0.0.0/16" }).pipe(Effect.asVoid),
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
        initialized: false,
        objects: 0,
        encryption: "AES256",
        blockPublicAccess: true,
      });
      await deployStack(w);
      const before = w.cloud.objectActions.length;
      const report = await run(w, status());
      expect(report).toMatchObject({ initialized: true, mutexes: 0 });
      expect(report.objects).toBe(bucket?.objects.size);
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
  it(
    "deletes nothing it did not write, unless forced",
    inCloud(async (w) => {
      await run(w, bootstrap());
      await deployStack(w);
      const objects = w.cloud.buckets.get(NAME)?.objects;
      const size = objects?.size;
      objects?.set(".alchemy-mutex/abandoned", "1");
      expect(await run(w, status())).toMatchObject({ mutexes: 1, objects: size });
      await expect(run(w, teardown())).rejects.toThrow(/abandoned mutex/);
      objects?.delete(".alchemy-mutex/abandoned");
      // The same bucket seen through a prefix holds somebody else's objects.
      await expect(run(w, teardown({ prefix: "team" }))).rejects.toThrow(/not Alchemy state/);
      expect(objects?.size).toBe(size);
      expect((await run(w, teardown({ prefix: "team", force: true }))).deleted).toHaveLength(2);
      expect(w.cloud.buckets.size).toBe(0);
    }),
  );
});
