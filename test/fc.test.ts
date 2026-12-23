import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import * as Aliyun from "../src/index.ts";
import { inCloud, nodeFunction, text, type World } from "./world.ts";

const { FC } = Aliyun;
const paths = (w: World) =>
  [...w.cloud.fc.keys()].map((path) => path.replace("/2023-03-30/functions/", "")).toSorted();
const failure = (w: World, resource: Parameters<World["deploy"]>[0]) =>
  w.deploy(resource).then(
    () => "deployed",
    (e: unknown) => String(e),
  );

describe("function settings", () => {
  it(
    "create, stay, update, repair drift, replace and go with their function",
    inCloud(async (w) => {
      let revision = 1;
      const deadLetters = "acs:mns:cn-hongkong:123456:/queues/dead-letters";
      const stack = Effect.gen(function* () {
        const later = revision >= 2;
        const fn = yield* FC.Function("App", { ...nodeFunction, functionName: "app" });
        const alias = yield* FC.Alias("Live", {
          functionName: fn.functionName,
          aliasName: revision >= 3 ? "stable" : "live",
          versionId: later ? "2" : "1",
          additionalVersionWeight: later ? undefined : { "2": 0.1 },
          description: later ? undefined : "current",
        });
        const async = yield* FC.AsyncInvokeConfig("Async", {
          functionName: fn.functionName,
          qualifier: revision >= 3 ? "stable" : undefined,
          maxAsyncEventAgeInSeconds: later ? undefined : 60,
          maxAsyncRetryAttempts: 0,
          destinationConfig: later ? undefined : { onFailure: { destination: deadLetters } },
        });
        const concurrency = yield* FC.ConcurrencyConfig("Reserved", {
          functionName: fn.functionName,
          reservedConcurrency: later ? 0 : 20,
        });
        return { alias, async, concurrency };
      });
      const first = await w.deploy(stack);
      expect(first.summary.create).toBe(4);
      expect(first.outputs).toEqual({
        alias: {
          functionName: "app",
          region: "cn-hongkong",
          aliasName: "live",
          versionId: "1",
          additionalVersionWeight: { "2": 0.1 },
          description: "current",
        },
        async: {
          functionName: "app",
          region: "cn-hongkong",
          qualifier: "LATEST",
          maxAsyncEventAgeInSeconds: 60,
          maxAsyncRetryAttempts: 0,
          destinationConfig: { onFailure: { destination: deadLetters } },
        },
        concurrency: { functionName: "app", region: "cn-hongkong", reservedConcurrency: 20 },
      });
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 4, update: 0 });
      const drifted = async () =>
        (await w.drift(stack)).resources
          .filter((r) => r.status !== "in-sync")
          .map((r) => r.logicalId);
      expect(await drifted()).toEqual([]);
      for (const [path, row] of w.cloud.fc) if (path.endsWith("/live")) row.versionId = "9";
      expect(await drifted()).toEqual(["Live"]);

      revision = 2;
      const second = await w.deploy(stack);
      expect(second.summary).toMatchObject({ update: 3, noop: 1 });
      expect(second.outputs).toMatchObject({
        alias: { versionId: "2", additionalVersionWeight: {}, description: "" },
        async: { maxAsyncEventAgeInSeconds: 86400, destinationConfig: {} },
        concurrency: { reservedConcurrency: 0 },
      });
      revision = 3;
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 2, noop: 2 });
      expect(paths(w)).toEqual([
        "app",
        "app/aliases/stable",
        "app/async-invoke-config?qualifier=stable",
        "app/concurrency",
      ]);
      await w.destroy(stack);
      expect(paths(w)).toEqual([]);
    }),
  );
  it(
    "refuse values Function Compute would refuse",
    inCloud(async (w) => {
      const functionName = "app";
      const alias = { functionName, aliasName: "live", versionId: "1" };
      expect(await failure(w, FC.Alias("A", { ...alias, aliasName: "1st" }))).toMatch(/alias name/);
      expect(
        await failure(w, FC.Alias("B", { ...alias, additionalVersionWeight: { "2": 10 } })),
      ).toMatch(/from 0 to 1/);
      expect(
        await failure(
          w,
          FC.AsyncInvokeConfig("C", { functionName, maxAsyncEventAgeInSeconds: 604801 }),
        ),
      ).toMatch(/1 to 604800/);
      expect(
        await failure(w, FC.AsyncInvokeConfig("D", { functionName, maxAsyncRetryAttempts: 9 })),
      ).toMatch(/0 to 8/);
      expect(
        await failure(w, FC.ConcurrencyConfig("E", { functionName, reservedConcurrency: 1.5 })),
      ).toMatch(/whole number/);
      expect(w.cloud.fc.size).toBe(0);
    }),
  );
  it(
    "accepts null state and lastUpdateStatus from FC 3.0 GetFunction and waits for role migration",
    inCloud(async (w) => {
      w.cloud.settings.nullFunctionState = true;
      let targetRole: "blue" | "green" = "blue";
      const stack = Effect.gen(function* () {
        const blue = yield* Aliyun.RAM.Role("Blue", {
          roleName: "fc-null-state-blue",
          trustService: "fc.aliyuncs.com",
        });
        const green = yield* Aliyun.RAM.Role("Green", {
          roleName: "fc-null-state-green",
          trustService: "fc.aliyuncs.com",
        });
        const bucket = yield* Aliyun.OSS.Bucket("Bucket", {
          bucketName: "fc-null-state-bucket",
          forceDestroy: true,
        });
        const fn = yield* FC.Function(
          "Web",
          Effect.gen(function* () {
            yield* Aliyun.OSS.PutObject(bucket);
            return {
              functionName: "web-null-state",
              runtime: "custom.debian12" as const,
              handler: "index.handler",
              ramRole: targetRole === "blue" ? blue : green,
              code: { zipFile: Buffer.from("ok").toString("base64") },
              customRuntimeConfig: { command: ["node", "server.js"], port: 3000 },
            };
          }).pipe(Effect.provide(Aliyun.OSS.bindings)),
        );
        return { state: fn.state, functionName: fn.functionName, blueArn: blue.arn };
      });
      const first = await w.deploy(stack);
      expect(first.summary.create).toBe(4);
      expect(first.outputs).toMatchObject({ state: "Active", functionName: "web-null-state" });
      expect((await w.deploy(stack)).summary.noop).toBe(4);
      expect((await w.drift(stack)).resources.filter((r) => r.status !== "in-sync")).toEqual([]);

      // During role migration with both status fields null, GetFunction may briefly report the old role.
      targetRole = "green";
      const blueArn = (first.outputs as { blueArn: string }).blueArn;
      w.cloud.settings.lagFunctionRoles.push(blueArn);
      const since = w.cloud.actions.length;
      const migrated = await w.deploy(stack);
      expect(migrated.summary.update).toBe(1);
      const actions = w.cloud.actions.slice(since);
      const getIndices = actions
        .map((a, i) => (a === "GetFunction" ? i : -1))
        .filter((i) => i >= 0);
      const detachIndex = actions.indexOf("DetachPolicyFromRole");
      expect(getIndices.length).toBeGreaterThanOrEqual(2);
      expect(detachIndex).toBeGreaterThan(getIndices[1]);
      await w.destroy(stack);
    }),
  );
});

describe("InvokeFunction", () => {
  const callers = Effect.gen(function* () {
    const resize = yield* FC.Function("Resize", { ...nodeFunction, functionName: "resize" });
    yield* FC.Function("Delete", { ...nodeFunction, functionName: "delete-all" });
    yield* FC.Function(
      "App",
      Effect.gen(function* () {
        yield* FC.InvokeFunction(resize);
        return { ...nodeFunction, functionName: "app" };
      }).pipe(Effect.provide(FC.InvokeFunctionHttp)),
    );
  });
  const invoke = (functionName: string, request?: Aliyun.FC.InvokeFunctionRequest) =>
    Effect.gen(function* () {
      const call = yield* FC.InvokeFunction({ functionName });
      return yield* call(request);
    });
  it(
    "may call one function and nothing else",
    inCloud(async (w) => {
      await w.deploy(callers);
      expect(w.grantsOf("app")).toEqual([
        {
          Effect: "Allow",
          Action: ["fc:InvokeFunction"],
          Resource: ["acs:fc:cn-hongkong:123456:functions/resize"],
        },
      ]);
      expect((await w.runIn("app", invoke("resize"))).status).toBe(200);
      for (const other of ["delete-all", "app"])
        await expect(w.runIn("app", invoke(other))).rejects.toMatchObject({
          status: 403,
          code: "AccessDenied",
        });
      expect(w.cloud.decisions.map((d) => [d.resource.split("/")[1], d.allowed])).toEqual([
        ["resize", true],
        ["delete-all", false],
        ["app", false],
      ]);
      await expect(
        w.runIn(
          "app",
          Effect.gen(function* () {
            const list = yield* Aliyun.OSS.ListObjectsV2({ bucketName: "any-bucket" });
            return yield* list();
          }),
        ),
      ).rejects.toMatchObject({ status: 403 });
    }),
  );
  it(
    "returns bytes, queues events, and reports a function that failed",
    inCloud(async (w) => {
      await w.deploy(callers);
      w.cloud.handlers.set("resize", (event) => {
        const text = event.toString();
        return text === "fail"
          ? { body: '{"errorMessage":"boom"}', errorType: "HandledInvocationError" }
          : { body: "resized " + text };
      });
      const [sync, queued, failed] = await w.runIn(
        "app",
        Effect.all([
          invoke("resize", { payload: '{"key":"é"}', contentType: "application/json" }),
          invoke("resize", { payload: new Uint8Array([1, 2]), invocationType: "Async" }),
          invoke("resize", { payload: "fail" }),
        ]),
      );
      expect(sync).toMatchObject({ status: 200, requestId: "request-1" });
      expect(text(sync.body)).toBe('resized {"key":"é"}');
      expect(sync).not.toHaveProperty("errorType");
      expect(queued).toMatchObject({ status: 202, body: new Uint8Array() });
      expect(failed).toMatchObject({ status: 200, errorType: "HandledInvocationError" });
      expect(w.cloud.invocations).toEqual([
        { functionName: "resize", type: "Sync", contentType: "application/json" },
        { functionName: "resize", type: "Async", contentType: "application/octet-stream" },
        { functionName: "resize", type: "Sync", contentType: "application/octet-stream" },
      ]);
    }),
  );
  it(
    "is sent once, because the function may have run",
    inCloud(async (w) => {
      await w.deploy(callers);
      w.cloud.faults.set("InvokeFunction", [503]);
      await expect(w.runIn("app", invoke("resize"))).rejects.toMatchObject({ status: 503 });
      expect(w.cloud.actions.filter((a) => a === "InvokeFunction")).toHaveLength(1);
      await expect(w.runIn("app", invoke("../other"))).rejects.toMatchObject({
        _tag: "AliyunValidationError",
      });
      await expect(w.runIn("app", invoke("resize", { timeoutSeconds: 0 }))).rejects.toMatchObject({
        _tag: "AliyunValidationError",
      });
    }),
  );
});
