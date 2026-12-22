import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { FetchHttpClient } from "effect/http";
import { expect, it } from "vitest";
import * as Aliyun from "../src/index.ts";
import { mockAlibabaCloud } from "./mockAlibabaCloud.ts";

type Cloud = Awaited<ReturnType<typeof mockAlibabaCloud>>;
type Store = ReturnType<typeof Aliyun.bucketObjects>;
const bucket = "state-fixture";
async function withStore<E>(check: (cloud: Cloud, store: Store) => Effect.Effect<void, E>) {
  const cloud = await mockAlibabaCloud();
  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* (yield* Aliyun.AliyunEnvironment)();
        yield* Aliyun.OSS.configureBucket(client, bucket, {}, true);
        yield* check(cloud, Aliyun.bucketObjects(client, bucket));
      }).pipe(
        Effect.provide(Aliyun.AliyunEnvironment.layer(cloud.credentials)),
        Effect.provide(FetchHttpClient.layer),
      ),
    );
  } finally {
    cloud.close();
  }
}

it("times out a stalled state mutation at the HTTP deadline and releases the mutex", () =>
  withStore((cloud, store) =>
    Effect.gen(function* () {
      cloud.faults.set("object.PUT", ["stall"]);
      const fiber = yield* Effect.forkChild(Effect.flip(store.write("lease", "first")));
      yield* Effect.promise(() => cloud.stalled);
      yield* TestClock.adjust("61 seconds");
      expect((yield* Fiber.join(fiber)).message).toContain("timed out");
      expect(cloud.objectActions).toEqual(["mutex.PUT", "object.PUT", "mutex.DELETE"]);
      expect(yield* store.write("lease", "second")).toBeDefined();
    }).pipe(Effect.provide(TestClock.layer())),
  ));

it("retries a transient mutex DELETE without repeating a committed state write", () =>
  withStore((cloud, store) =>
    Effect.gen(function* () {
      cloud.faults.set("mutex.DELETE", [503]);
      const version = yield* store.write("lease", "stored");
      expect(cloud.objectActions).toEqual([
        "mutex.PUT",
        "object.PUT",
        "mutex.DELETE",
        "mutex.GET",
        "mutex.DELETE",
      ]);
      expect(yield* store.read("lease")).toEqual({ version, text: "stored" });
      expect([...(cloud.buckets.get(bucket)?.objects.keys() ?? [])]).toEqual(["lease"]);
    }),
  ));

it("does not release another writer's mutex after a lost response", () =>
  withStore((cloud, store) =>
    Effect.gen(function* () {
      cloud.faults.set("mutex.DELETE", ["lostRelease"]);
      expect(yield* store.write("lease", "stored")).toBeDefined();
      expect(cloud.objectActions).toEqual(["mutex.PUT", "object.PUT", "mutex.DELETE", "mutex.GET"]);
      expect([...(cloud.buckets.get(bucket)?.objects.values() ?? [])]).toContain("another writer");
    }),
  ));

it("keeps the original mutation error when the mutex release also fails", () =>
  withStore((cloud, store) =>
    Effect.gen(function* () {
      cloud.faults.set("object.PUT", [{ status: 403, code: "WriteDenied" }]);
      cloud.faults.set("mutex.DELETE", [{ status: 403, code: "CleanupDenied" }]);
      expect((yield* Effect.flip(store.write("lease", "blocked"))).message).toContain(
        "WriteDenied",
      );
    }),
  ));

it("fails preflight if DeleteObject is denied for state keys", () =>
  withStore((cloud, store) =>
    Effect.gen(function* () {
      cloud.faults.set("object.DELETE", [{ status: 403, code: "DeleteDenied" }]);
      expect((yield* Effect.flip(Aliyun.verifyConditions(store, "stage"))).message).toContain(
        "DeleteDenied",
      );
    }),
  ));
