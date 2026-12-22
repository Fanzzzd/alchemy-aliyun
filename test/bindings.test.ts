import { describe, expect, it, vi } from "vitest";
import { Effect, Layer, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import * as Aliyun from "../src/index.ts";
import { otherHosts, Server, Worker } from "./otherCloud.ts";
import { inCloud, nodeFunction, text, type World } from "./world.ts";

const { AliyunBindings, AliyunEnvironment, FC, OSS, RAM } = Aliyun;
const uploads = { bucketName: "uploads-test" };
const readUploads = [
  { Effect: "Allow", Action: ["oss:GetObject"], Resource: ["acs:oss:*:*:uploads-test/*"] },
  { Effect: "Allow", Action: ["oss:ListObjects"], Resource: ["acs:oss:*:*:uploads-test"] },
];
const get = (bucket: Aliyun.OSS.BucketRef, key: string) =>
  Effect.gen(function* () {
    const get = yield* OSS.GetObject(bucket);
    return text((yield* get({ key })).body);
  });
const ramOf = (w: World) => ({
  users: w.cloud.ram.users.size,
  roles: w.cloud.ram.roles.size,
  policies: w.cloud.ram.policies.size,
});
const fnRow = (w: World, name: string) => w.cloud.fc.get("/2023-03-30/functions/" + name);

describe("Bind on a host that runs as a RAM role", () => {
  it(
    "creates, changes and removes the permissions of a function with its bindings",
    inCloud(async (w) => {
      let bound: ("read" | "write")[] = [];
      let memorySize = 256;
      const app = Effect.gen(function* () {
        const bucket = yield* OSS.Bucket("Uploads", { ...uploads, forceDestroy: true });
        const fn = yield* FC.Function(
          "App",
          Effect.gen(function* () {
            if (bound.includes("read")) yield* OSS.GetObject(bucket);
            if (bound.includes("write")) yield* OSS.PutObject(bucket);
            return { ...nodeFunction, functionName: "app", memorySize };
          }).pipe(Effect.provide(OSS.bindings)),
        );
        return { arn: fn.arn };
      });
      await w.deploy(app);
      expect(fnRow(w, "app")?.role).toBeUndefined();
      expect(ramOf(w)).toEqual({ users: 0, roles: 0, policies: 0 });

      bound = ["read"];
      expect((await w.deploy(app)).summary).toMatchObject({ update: 1, noop: 1, create: 0 });
      expect(w.grantsOf("app")).toEqual(readUploads);
      expect(ramOf(w)).toEqual({ users: 0, roles: 1, policies: 1 });
      // Deploying the function comes after its permissions.
      expect(w.cloud.actions.lastIndexOf("UpdateFunction")).toBeGreaterThan(
        w.cloud.actions.lastIndexOf("AttachPolicyToRole"),
      );
      const [role] = w.cloud.ram.roles.values();
      expect(JSON.parse(role.AssumeRolePolicyDocument).Statement).toEqual([
        {
          Effect: "Allow",
          Action: ["sts:AssumeRole"],
          Principal: { Service: ["fc.aliyuncs.com"] },
        },
      ]);
      w.cloud.buckets.get("uploads-test")?.objects.set("a", "1");
      expect(await w.runIn("app", get(uploads, "a"))).toBe("1");
      expect((await w.deploy(app)).summary).toMatchObject({ update: 0, noop: 2 });
      expect((await w.drift(app)).resources.map((r) => r.status)).toEqual(["in-sync", "in-sync"]);

      memorySize = 512;
      bound = ["write", "read"];
      await w.deploy(app);
      expect(w.grantsOf("app").flatMap((s) => s.Action)).toEqual([
        "oss:GetObject",
        "oss:PutObject",
        "oss:ListObjects",
      ]);
      expect(ramOf(w)).toEqual({ users: 0, roles: 1, policies: 1 });
      bound = ["write"];
      await w.deploy(app);
      await expect(w.runIn("app", get(uploads, "a"))).rejects.toMatchObject({ status: 403 });

      bound = [];
      await w.deploy(app);
      expect(fnRow(w, "app")?.role).toBe("");
      expect(ramOf(w)).toEqual({ users: 0, roles: 0, policies: 0 });
      bound = ["read"];
      await w.deploy(app);
      await w.destroy(app);
      expect(ramOf(w)).toEqual({ users: 0, roles: 0, policies: 0 });
      expect(w.cloud.fc.size + w.cloud.buckets.size).toBe(0);
      expect(w.cloud.actions).not.toContain("CreateUser");
      expect(w.cloud.actions).not.toContain("CreateAccessKey");
    }),
  );
  it(
    "puts the permissions on the role a function names, and moves them with the role",
    inCloud(async (w) => {
      let by: "resource" | "arn" | "none" = "resource";
      const app = Effect.gen(function* () {
        const bucket = yield* OSS.Bucket("Uploads", { ...uploads, forceDestroy: true });
        const role = yield* RAM.Role("AppRole", {
          roleName: "app-role",
          trustService: "fc.aliyuncs.com",
        });
        yield* FC.Function(
          "App",
          Effect.gen(function* () {
            yield* OSS.GetObject(bucket);
            const props = { ...nodeFunction, functionName: "app" };
            if (by === "resource") return { ...props, ramRole: role };
            return by === "arn" ? { ...props, role: "acs:ram::123456:role/shared" } : props;
          }).pipe(Effect.provide(OSS.GetObjectHttp)),
        );
      });
      await w.deploy(app);
      expect([...w.cloud.ram.roles.keys()]).toEqual(["app-role"]);
      expect(fnRow(w, "app")?.role).toBe("acs:ram::123456:role/app-role");
      expect(w.grantsOf("app")).toEqual(readUploads);
      w.cloud.buckets.get("uploads-test")?.objects.set("a", "1");
      expect(await w.runIn("app", get(uploads, "a"))).toBe("1");
      expect((await w.deploy(app)).summary).toMatchObject({ update: 0, noop: 3 });

      by = "none";
      await w.deploy(app);
      expect(w.cloud.ram.roles.get("app-role")?.attached.size).toBe(0);
      expect(w.grantsOf("app")).toEqual(readUploads);
      expect(ramOf(w)).toMatchObject({ roles: 2 });

      // A role that is not in the stack. The function gives it back as it was.
      const [auto] = [...w.cloud.ram.roles.values()].filter((r) => r.attached.size);
      w.cloud.ram.roles.set("shared", { ...auto, attached: new Set() });
      by = "arn";
      await w.deploy(app);
      expect([...w.cloud.ram.roles.keys()].toSorted()).toEqual(["app-role", "shared"]);
      expect(fnRow(w, "app")?.role).toBe("acs:ram::123456:role/shared");
      expect(w.grantsOf("app")).toEqual(readUploads);
      await w.destroy(app);
      expect([...w.cloud.ram.roles]).toMatchObject([["shared", { attached: new Set() }]]);
      expect(w.cloud.ram.policies.size).toBe(0);
    }),
  );
  it(
    "takes statements on a RAM role that is the host itself",
    inCloud(async (w) => {
      await w.deploy(
        Effect.gen(function* () {
          const bucket = yield* OSS.Bucket("Uploads", uploads);
          yield* RAM.Role(
            "Vm",
            Effect.gen(function* () {
              yield* OSS.GetObject(bucket);
              return { roleName: "vm", trustService: "ecs.aliyuncs.com" };
            }).pipe(Effect.provide(OSS.GetObjectHttp)),
          );
        }),
      );
      expect(ramOf(w)).toEqual({ users: 0, roles: 1, policies: 1 });
      const [policy] = w.cloud.ram.policies.values();
      expect(JSON.parse(policy.versions[0].PolicyDocument).Statement).toEqual(readUploads);
    }),
  );
  it(
    "refuses a function role that is no RAM role before it changes anything",
    inCloud(async (w) => {
      await expect(
        w.deploy(
          Effect.gen(function* () {
            const bucket = yield* OSS.Bucket("Uploads", uploads);
            yield* FC.Function(
              "App",
              Effect.gen(function* () {
                yield* OSS.GetObject(bucket);
                return { ...nodeFunction, functionName: "app", role: "app-role" };
              }).pipe(Effect.provide(OSS.GetObjectHttp)),
            );
          }),
        ),
      ).rejects.toThrow(/ACS resource name/);
      expect(w.cloud.fc.size).toBe(0);
    }),
  );
});

describe("Bind on a host of another cloud", () => {
  const roleOfHost = (w: World) => {
    const { ALCHEMY_ALIYUN_ROLE_ARN = "" } = otherHosts.values().next().value ?? {};
    return w.cloud.ram.roles.get(w.cloud.ram.roleOf(ALCHEMY_ALIYUN_ROLE_ARN));
  };
  it(
    "lets a worker assume one role with a key that can do nothing else",
    inCloud(async (w) => {
      type Read = Effect.Success<ReturnType<Aliyun.OSS.GetObject["Service"]>>;
      let read: Read = () => Effect.die("not deployed");
      const app = Effect.gen(function* () {
        const bucket = yield* OSS.Bucket("Uploads", { ...uploads, forceDestroy: true });
        yield* Worker(
          "Api",
          {},
          Effect.gen(function* () {
            read = yield* OSS.GetObject(bucket);
            yield* OSS.PutObject(bucket);
            return {};
          }).pipe(Effect.provide([OSS.GetObjectHttp, OSS.PutObjectHttp])),
        );
      });
      const { resources } = await w.deploy(app);
      expect(resources.map((r) => r.logicalId).toSorted()).toEqual([
        "Api",
        "ApiAccessKey",
        "ApiAssumeRole",
        "ApiAssumeRoleAttachment",
        "ApiRole",
        "ApiUser",
        "Uploads",
      ]);
      const env = otherHosts.get("Api") ?? {};
      expect(Object.keys(env).toSorted()).toEqual([
        "ALCHEMY_ALIYUN_ACCESS_KEY_ID",
        "ALCHEMY_ALIYUN_ACCESS_KEY_SECRET",
        "ALCHEMY_ALIYUN_REGION",
        "ALCHEMY_ALIYUN_ROLE_ARN",
        "Uploads_bucketName",
        "Uploads_region",
      ]);
      const [[userName, user]] = w.cloud.ram.users;
      const [key] = user.attached;
      const policy = w.cloud.ram.policies.get(key.replace("Custom:", ""));
      expect(user.attached.size).toBe(1);
      expect(JSON.parse(policy?.versions[0].PolicyDocument ?? "").Statement).toEqual([
        { Effect: "Allow", Action: ["sts:AssumeRole"], Resource: [env.ALCHEMY_ALIYUN_ROLE_ARN] },
      ]);
      expect(JSON.parse(roleOfHost(w)?.AssumeRolePolicyDocument ?? "").Statement).toEqual([
        {
          Effect: "Allow",
          Action: ["sts:AssumeRole"],
          Principal: { RAM: ["acs:ram::123456:user/" + userName] },
        },
      ]);

      // The worker itself: a bundle, with only its own environment.
      const asWorker = async <A, E>(program: Effect.Effect<A, E>) => {
        vi.stubGlobal("__ALCHEMY_RUNTIME__", true);
        try {
          return await w.runWith(
            { ...env, ALIBABA_CLOUD_ENDPOINT_OVERRIDE: w.cloud.credentials.endpointOverride },
            program,
          );
        } finally {
          vi.unstubAllGlobals();
        }
      };
      w.cloud.buckets.get("uploads-test")?.objects.set("a", "1");
      w.cloud.decisions.length = 0;
      const started = w.cloud.actions.length;
      const bodies = await asWorker(
        Effect.all([read({ key: "a" }), read({ key: "a" })], { concurrency: 1 }),
      );
      expect(bodies.map((r) => text(r.body))).toEqual(["1", "1"]);
      // One session serves both reads.
      expect(w.cloud.actions.slice(started)).toEqual(["AssumeRole", "OSS", "OSS"]);
      expect(w.cloud.decisions.map((d) => [d.caller, d.action])).toEqual([
        [userName, "sts:AssumeRole"],
        [w.cloud.ram.roleOf(env.ALCHEMY_ALIYUN_ROLE_ARN), "oss:GetObject"],
        [w.cloud.ram.roleOf(env.ALCHEMY_ALIYUN_ROLE_ARN), "oss:GetObject"],
      ]);
      // An hour later the session is about to end, so the worker starts another.
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 56 * 60_000 });
      const later = w.cloud.actions.length;
      try {
        await asWorker(read({ key: "a" }));
      } finally {
        vi.useRealTimers();
      }
      expect(w.cloud.actions.slice(later)).toEqual(["AssumeRole", "OSS"]);
      // The key alone reaches neither the bucket nor RAM.
      const secret = JSON.parse(env.ALCHEMY_ALIYUN_ACCESS_KEY_SECRET).value;
      const asUser = {
        ALIBABA_CLOUD_ACCESS_KEY_ID: env.ALCHEMY_ALIYUN_ACCESS_KEY_ID,
        ALIBABA_CLOUD_ACCESS_KEY_SECRET: secret,
        ALIBABA_CLOUD_ENDPOINT_OVERRIDE: w.cloud.credentials.endpointOverride,
      };
      await expect(w.runWith(asUser, get(uploads, "a"))).rejects.toMatchObject({ status: 403 });

      expect((await w.deploy(app)).summary).toMatchObject({ update: 0, noop: 7 });
      await w.destroy(app);
      expect(ramOf(w)).toEqual({ users: 0, roles: 0, policies: 0 });
      expect(otherHosts.size).toBe(0);
    }),
  );
  it(
    "gives a host without a runtime context plain environment variables",
    inCloud(async (w) => {
      const app = Effect.gen(function* () {
        const bucket = yield* OSS.Bucket("Uploads", { ...uploads, forceDestroy: true });
        yield* Server(
          "Vps",
          Effect.gen(function* () {
            const read = yield* OSS.GetObject(bucket);
            const answer = yield* Effect.result(read({ key: "a" }));
            expect(answer).toMatchObject({
              failure: {
                _tag: "AliyunValidationError",
                message: expect.stringContaining("Uploads.bucketName"),
              },
            });
            return { env: { PORT: 3000 } };
          }).pipe(Effect.provide(OSS.GetObjectHttp)),
        );
      });
      await w.deploy(app);
      const env = otherHosts.get("Vps") ?? {};
      expect(env.PORT).toBe("3000");
      const user = w.cloud.ram.users.values().next().value;
      expect(env.ALCHEMY_ALIYUN_ACCESS_KEY_SECRET).toBe(
        user?.keys.get(env.ALCHEMY_ALIYUN_ACCESS_KEY_ID)?.secret,
      );
      w.cloud.buckets.get("uploads-test")?.objects.set("a", "1");
      const process: Record<string, string> = {
        ...env,
        ALIBABA_CLOUD_ENDPOINT_OVERRIDE: w.cloud.credentials.endpointOverride,
      };
      expect(await w.runWith(process, get(uploads, "a"))).toBe("1");
      await expect(w.runWith(process, get({ bucketName: "another" }, "a"))).rejects.toMatchObject({
        status: 403,
      });
      const { ALCHEMY_ALIYUN_ROLE_ARN: _, ...incomplete } = process;
      await expect(w.runWith(incomplete, get(uploads, "a"))).rejects.toMatchObject({
        _tag: "AliyunCredentialsError",
      });
      await w.destroy(app);
    }),
  );
});

describe("Bind without a host", () => {
  it(
    "creates nothing and calls with the credentials around it",
    inCloud(async (w) => {
      const { summary } = await w.deploy(
        Effect.gen(function* () {
          const bucket = yield* OSS.Bucket("Uploads", uploads);
          yield* OSS.GetObject(bucket);
        }).pipe(Effect.provide(OSS.GetObjectHttp)),
      );
      expect(summary.create).toBe(1);
      expect(ramOf(w)).toEqual({ users: 0, roles: 0, policies: 0 });
      w.cloud.buckets.get("uploads-test")?.objects.set("a", "1");
      expect(await w.runWith(w.accountEnvironment, get(uploads, "a"))).toBe("1");
      expect(
        await w.runWith(
          {},
          get(uploads, "a").pipe(
            Effect.provide(
              AliyunEnvironment.layer(w.cloud.credentials).pipe(
                Layer.provide(FetchHttpClient.layer),
              ),
            ),
          ),
        ),
      ).toBe("1");
      await expect(w.runWith({}, get(uploads, "a"))).rejects.toMatchObject({
        _tag: "AliyunCredentialsError",
      });
    }),
  );
});

describe("withClient", () => {
  const caller = (region?: string) =>
    Effect.gen(function* () {
      const client = yield* AliyunBindings.withClient(region ? Effect.succeed(region) : undefined);
      return { region: client.region, accountId: yield* client.accountId };
    });
  it(
    "takes the credentials of the invocation, then the host, then the environment",
    inCloud(async (w) => {
      await w.deploy(FC.Function("App", { ...nodeFunction, functionName: "app" }));
      const env = w.cloud.functionEnvironment("app");
      await expect(w.runWith(env, caller())).rejects.toMatchObject({
        _tag: "AliyunCredentialsError",
      });
      expect(await w.runWith({ ...w.accountEnvironment, ...env }, caller())).toEqual({
        region: "cn-hongkong",
        accountId: "123456",
      });
      const invocation = {
        credentials: {
          accessKeyId: w.cloud.credentials.accessKeyId,
          accessKeySecret: Redacted.value(w.cloud.credentials.accessKeySecret),
          securityToken: "",
        },
        region: "cn-shanghai",
        accountId: "9007199254740993",
      };
      const called = caller().pipe(Effect.provideService(AliyunBindings.FcInvocation, invocation));
      expect(await w.runWith({ ...w.accountEnvironment, ...env }, called)).toEqual({
        region: "cn-shanghai",
        accountId: "9007199254740993",
      });
    }),
  );
  it(
    "uses the region it is given and keeps long account IDs exact",
    inCloud(async (w) => {
      const env = { ...w.accountEnvironment, ALIBABA_CLOUD_ACCOUNT_ID: "9007199254740993" };
      expect(await w.runWith(env, caller("cn-beijing"))).toEqual({
        region: "cn-beijing",
        accountId: "9007199254740993",
      });
    }),
  );
});

describe("sortResourcesByLogicalId", () => {
  it("sorts a copy by logical ID and then by qualified name", () => {
    const resources = [
      { LogicalId: "b" },
      { LogicalId: "a", FQN: "two/a" },
      { LogicalId: "B" },
      { LogicalId: "a", FQN: "one/a" },
    ];
    expect(AliyunBindings.sortResourcesByLogicalId(resources)).toEqual([
      { LogicalId: "B" },
      { LogicalId: "a", FQN: "one/a" },
      { LogicalId: "a", FQN: "two/a" },
      { LogicalId: "b" },
    ]);
    expect(resources[0]).toEqual({ LogicalId: "b" });
  });
});
