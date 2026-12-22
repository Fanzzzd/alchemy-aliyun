import { describe, expect, it } from "vitest";
import * as Alchemist from "alchemy/Alchemist";
import { Effect } from "effect";
import { createHash } from "node:crypto";
import * as Aliyun from "../src/index.ts";
import { execute, inCloud, type World } from "./world.ts";

const { OSS } = Aliyun;
const failure = (w: World, resource: Parameters<World["deploy"]>[0]) =>
  w.deploy(resource).then(
    () => "deployed",
    (e: unknown) => String(e),
  );

describe("Bucket", () => {
  it(
    "is emptied before it is deleted only when forceDestroy is true",
    inCloud(async (w) => {
      let forceDestroy = "false" as unknown as boolean;
      const stack = Effect.gen(function* () {
        yield* OSS.Bucket("Site", { bucketName: "site-test", forceDestroy });
      });
      await w.deploy(stack);
      const objects = w.cloud.buckets.get("site-test")?.objects;
      objects?.set("private.csv", "name,salary");
      await expect(w.destroy(stack)).rejects.toThrow(/BucketNotEmpty/);
      expect([...(objects ?? [])]).toEqual([["private.csv", "name,salary"]]);
      forceDestroy = true;
      await w.deploy(stack);
      await w.destroy(stack);
      expect(w.cloud.buckets.size).toBe(0);
    }),
  );
});

describe("BucketObject", () => {
  it(
    "uploads only what changed, repairs drift and deletes the object",
    inCloud(async (w) => {
      let props: Partial<Aliyun.OSS.BucketObjectProps> = {};
      const stack = Effect.gen(function* () {
        const bucket = yield* OSS.Bucket("Site", { bucketName: "site-test" });
        const object = yield* OSS.BucketObject("Robots", {
          bucket: bucket.bucketName,
          key: "robots.txt",
          body: "User-agent: *",
          contentType: "text/plain",
          ...props,
        });
        return object;
      });
      const uploads = () => w.cloud.objectActions.filter((a) => a === "object.PUT").length;
      const stored = () => w.cloud.buckets.get("site-test")?.stored.get("robots.txt");
      const first = await w.deploy(stack);
      const sha256 = createHash("sha256").update("User-agent: *").digest("hex");
      expect(first.outputs).toEqual({
        bucket: "site-test",
        key: "robots.txt",
        region: "cn-hongkong",
        etag: createHash("md5").update("User-agent: *").digest("hex"),
        sha256,
        contentLength: 13,
        contentType: "text/plain",
        metadata: {},
      });
      // The same bytes in another form are no change.
      props = { body: new TextEncoder().encode("User-agent: *") };
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 2 });
      expect(uploads()).toBe(1);

      props = { ...props, cacheControl: "no-cache", metadata: { Owner: "web" } };
      expect((await w.deploy(stack)).summary).toMatchObject({ update: 1 });
      expect(stored()?.headers).toMatchObject({
        "cache-control": "no-cache",
        "x-oss-meta-owner": "web",
        "x-oss-meta-alchemy-sha256": sha256,
      });
      const drift = () => w.drift(stack);
      expect(Alchemist.Drift.hasDrift(await drift())).toBe(false);
      w.cloud.buckets.get("site-test")?.objects.set("robots.txt", "edited by hand");
      const scan = await drift();
      expect(Alchemist.Drift.hasDrift(scan)).toBe(true);
      await execute(Alchemist.Drift.execute(scan));
      expect(stored()?.bytes.toString()).toBe("User-agent: *");

      props = { key: "robots-2.txt", body: new Uint8Array([0, 255]) };
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 1 });
      expect([...(w.cloud.buckets.get("site-test")?.stored ?? [])]).toMatchObject([
        ["robots-2.txt", { bytes: Buffer.from([0, 255]) }],
      ]);
      await w.destroy(stack);
      expect(w.cloud.buckets.size).toBe(0);
    }),
  );
  it(
    "refuses keys and metadata OSS cannot store",
    inCloud(async (w) => {
      const object = (props: Partial<Aliyun.OSS.BucketObjectProps>) =>
        Effect.gen(function* () {
          const { bucketName: bucket } = yield* OSS.Bucket("Site", { bucketName: "site-test" });
          yield* OSS.BucketObject("Object", { bucket, key: "a", body: "", ...props });
        });
      expect(await failure(w, object({ key: "/a" }))).toMatch(/does not start with a slash/);
      expect(await failure(w, object({ key: "é".repeat(512) }))).toMatch(/1023 bytes/);
      expect(await failure(w, object({ metadata: { "a b": "1" } }))).toMatch(/metadata name/);
      expect(await failure(w, object({ metadata: { "Alchemy-SHA256": "1" } }))).toMatch(/reserved/);
      expect(await failure(w, object({ contentType: "text/plain\r\nx-evil: 1" }))).toMatch(
        /printable ASCII/,
      );
      expect(w.cloud.objectActions).not.toContain("object.PUT");
    }),
  );
});

describe("BucketPolicy", () => {
  it(
    "updates only for a change in meaning, repairs drift and deletes the policy",
    inCloud(async (w) => {
      const statement: Aliyun.OSS.BucketPolicyStatement = {
        Effect: "Allow",
        Principal: ["234567", "345678"],
        Action: ["oss:GetObject", "oss:ListObjects"],
        Resource: ["acs:oss:*:123456:site-test/*", "acs:oss:*:123456:site-test"],
      };
      let statements = [statement];
      const stack = Effect.gen(function* () {
        const bucket = yield* OSS.Bucket("Site", { bucketName: "site-test" });
        return yield* OSS.BucketPolicy("Partners", {
          bucket: bucket.bucketName,
          policy: { Version: "1", Statement: statements },
        });
      });
      const live = () => JSON.parse(w.cloud.buckets.get("site-test")?.config.get("policy") ?? "{}");
      const first = await w.deploy(stack);
      expect(first.outputs).toMatchObject({ bucket: "site-test", policy: live() });
      statements = [
        {
          Action: ["oss:ListObjects", "oss:GetObject"],
          Principal: ["345678", "234567"],
          Resource: [...statement.Resource].toReversed(),
          Effect: "Allow",
        },
      ];
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 2 });
      statements = [{ ...statement, Principal: "234567" }];
      expect((await w.deploy(stack)).summary).toMatchObject({ update: 1 });
      expect(live().Statement[0].Principal).toEqual(["234567"]);

      expect(Alchemist.Drift.hasDrift(await w.drift(stack))).toBe(false);
      const opened = live();
      opened.Statement[0].Principal = ["*"];
      w.cloud.buckets.get("site-test")?.config.set("policy", JSON.stringify(opened));
      const scan = await w.drift(stack);
      expect(Alchemist.Drift.hasDrift(scan)).toBe(true);
      await execute(Alchemist.Drift.execute(scan));
      expect(live().Statement[0].Principal).toEqual(["234567"]);

      const bucketOnly = OSS.Bucket("Site", { bucketName: "site-test" });
      await w.deploy(bucketOnly);
      expect(w.cloud.buckets.get("site-test")?.config.has("policy")).toBe(false);
      await w.destroy(bucketOnly);
    }),
  );
  it(
    "refuses a policy without a principal and one that already exists",
    inCloud(async (w) => {
      const statement = {
        Effect: "Allow",
        Action: "oss:GetObject",
        Resource: "acs:oss:*:*:site-test/*",
      } as const;
      const stack = (Statement: Aliyun.OSS.BucketPolicyStatement[]) =>
        Effect.gen(function* () {
          const bucket = yield* OSS.Bucket("Site", { bucketName: "site-test" });
          yield* OSS.BucketPolicy("Partners", {
            bucket: bucket.bucketName,
            policy: { Version: "1", Statement },
          });
        });
      expect(await failure(w, stack([statement as never]))).toMatch(/Principal/);
      w.cloud.buckets
        .get("site-test")
        ?.config.set("policy", JSON.stringify({ Version: "1", Statement: [statement] }));
      expect(await failure(w, stack([{ ...statement, Principal: "234567" }]))).not.toBe("deployed");
      expect(w.cloud.buckets.get("site-test")?.config.get("policy")).not.toContain("234567");
    }),
  );
});
