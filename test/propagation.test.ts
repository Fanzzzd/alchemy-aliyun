import { describe, expect, it } from "vitest";
import { Effect, Fiber, Layer, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import * as Aliyun from "../src/index.ts";
import { whilePropagating } from "../src/Propagation.ts";
import type { Refusal } from "./mockAlibabaCloud.ts";
import { inCloud, nodeFunction, type World } from "./world.ts";

const { FC, OSS, RAM } = Aliyun;
type Resources = Parameters<World["deploy"]>[0];
const count = (w: World, action: string) => w.cloud.actions.filter((a) => a === action).length;
const unknown = (kind: string): Refusal => ({ status: 404, code: "EntityNotExist." + kind });
/** How Function Compute may word it when it does not know the role yet. */
const notAssumable: Refusal = {
  status: 403,
  code: "AccessDenied",
  message: "Function Compute cannot assume the role acs:ram::123456:role/app, the role not exist",
};

const document: Aliyun.RAM.RamPolicyDocument = {
  Version: "1",
  Statement: [
    { Effect: "Allow", Action: "oss:GetObject", Resource: Aliyun.Arn.ossArn("a-bucket", "*") },
  ],
};
/** One of everything that RAM has to pass on before the next step works. */
const stack: Resources = Effect.gen(function* () {
  const policy = yield* RAM.Policy("Policy", { document });
  const user = yield* RAM.User("User");
  const group = yield* RAM.Group("Group");
  yield* RAM.UserPolicyAttachment("UserPolicy", {
    userName: user.userName,
    policyName: policy.policyName,
  });
  yield* RAM.GroupPolicyAttachment("GroupPolicy", {
    groupName: group.groupName,
    policyName: policy.policyName,
  });
  yield* RAM.GroupMembership("Member", { groupName: group.groupName, userName: user.userName });
  yield* RAM.AccessKey("Key", { userName: user.userName });
  const role = yield* RAM.Role("Role", {
    assumeRolePolicyDocument: {
      Version: "1",
      Statement: [{ Effect: "Allow", Action: "sts:AssumeRole", Principal: { RAM: user.arn } }],
    },
  });
  yield* RAM.RolePolicyAttachment("RolePolicy", {
    roleName: role.roleName,
    policyName: policy.policyName,
  });
  const bucket = yield* OSS.Bucket("Uploads", { bucketName: "uploads-test" });
  yield* FC.Function(
    "App",
    Effect.gen(function* () {
      yield* OSS.GetObject(bucket);
      return { ...nodeFunction, functionName: "app" };
    }).pipe(Effect.provide(OSS.GetObjectHttp)),
  );
});
const empty = (w: World) => {
  const { users, groups, roles, policies } = w.cloud.ram;
  return users.size + groups.size + roles.size + policies.size + w.cloud.fc.size === 0;
};

describe("a change that RAM has not passed on yet", () => {
  it.each<[string, Refusal]>([
    ["AttachPolicyToRole", unknown("Role")],
    ["AttachPolicyToRole", unknown("Policy")],
    ["AttachPolicyToUser", unknown("User")],
    ["AttachPolicyToGroup", unknown("Group")],
    ["AddUserToGroup", unknown("User")],
    ["CreateAccessKey", unknown("User")],
    ["CreateFunction", notAssumable],
    ["CreateFunction", { status: 403, code: "AccessDenied" }],
  ])("does not fail a deployment: %s", (action, refusal) =>
    inCloud(async (w) => {
      await w.deploy(stack);
      const usual = count(w, action);
      await w.destroy(stack);
      expect(empty(w)).toBe(true);

      w.cloud.faults.set(action, [refusal, refusal, refusal]);
      await w.deploy(stack);
      expect(count(w, action)).toBe(2 * usual + 3);
      expect(w.cloud.fc.size).toBe(1);
      expect(w.grantsOf("app")).toHaveLength(1);
      expect((await w.drift(stack)).resources.map((r) => r.status)).not.toContain("drifted");
      await w.destroy(stack);
      expect(empty(w)).toBe(true);
    })(),
  );
  it.each<Refusal>([{ status: 400, code: "MalformedPolicyDocument" }, unknown("User")])(
    "does not fail a role that trusts a new user: $code",
    (refusal) =>
      inCloud(async (w) => {
        const trusting = (service: boolean) =>
          Effect.gen(function* () {
            const user = yield* RAM.User("User");
            const Principal = service ? { Service: "fc.aliyuncs.com" } : { RAM: user.arn };
            yield* RAM.Role("Role", {
              description: user.userName,
              assumeRolePolicyDocument: {
                Version: "1",
                Statement: [{ Effect: "Allow", Action: "sts:AssumeRole", Principal }],
              },
            });
          });
        w.cloud.faults.set("CreateRole", [refusal, refusal]);
        await w.deploy(trusting(false));
        expect(count(w, "CreateRole")).toBe(3);
        await w.destroy(trusting(false));
        // A role that trusts a service depends on no user, so the refusal is final.
        w.cloud.faults.set("CreateRole", [refusal]);
        await expect(w.deploy(trusting(true))).rejects.toThrow(refusal.code);
        expect(count(w, "CreateRole")).toBe(4);
      })(),
  );
  it.each<[string, Resources, string]>([
    ["GetRole", RAM.Role("Role", { trustService: "fc.aliyuncs.com" }), "Role"],
    ["GetPolicy", RAM.Policy("Policy", { document }), "Policy"],
    ["GetUser", RAM.User("User"), "User"],
    ["GetGroup", RAM.Group("Group"), "Group"],
  ])("is read again until %s shows it", (action, resource, kind) =>
    inCloud(async (w) => {
      await w.deploy(resource);
      const usual = count(w, action);
      await w.destroy(resource);
      const before = count(w, action);
      // The first reads look for an existing one. The last read is the one after the write.
      w.cloud.faults.set(action, [
        ...Array.from({ length: usual - 1 }, () => undefined),
        unknown(kind),
        unknown(kind),
      ]);
      await w.deploy(resource);
      expect(count(w, action) - before).toBe(usual + 2);
    })(),
  );
  it.each<[string, string]>([
    ["DeletePolicy", "DeleteConflict.Policy.Role"],
    ["DeletePolicy", "DeleteConflict.Policy.User"],
    ["DeleteRole", "DeleteConflict.Role.Policy"],
    ["DeleteUser", "DeleteConflict.User.Policy"],
    ["DeleteUser", "DeleteConflict.User.AccessKey"],
    ["DeleteGroup", "DeleteConflict.Group.User"],
  ])("does not stop %s: %s", (action, code) =>
    inCloud(async (w) => {
      await w.deploy(stack);
      w.cloud.faults.set(action, [
        { status: 409, code },
        { status: 409, code },
      ]);
      await w.destroy(stack);
      expect(empty(w)).toBe(true);
    })(),
  );
  it(
    "ends a deployment when it never arrives",
    inCloud(async (w) => {
      const policy = RAM.Policy("Policy", { document });
      const attached = Effect.gen(function* () {
        const { policyName } = yield* policy;
        const { roleName } = yield* RAM.Role("Role", { trustService: "fc.aliyuncs.com" });
        yield* RAM.RolePolicyAttachment("RolePolicy", { roleName, policyName });
      });
      w.cloud.faults.set(
        "AttachPolicyToRole",
        Array.from({ length: 100 }, () => unknown("Role")),
      );
      await expect(w.deploy(attached)).rejects.toThrow(/EntityNotExist\.Role/);
      // The first attempt and the six retries of the test policy.
      expect(count(w, "AttachPolicyToRole")).toBe(7);

      w.cloud.faults.clear();
      await w.deploy(attached);
      await w.destroy(attached);
      w.cloud.faults.set(
        "GetPolicy",
        Array.from({ length: 100 }, () => unknown("Policy")),
      );
      await expect(w.deploy(policy)).rejects.toThrow(/does not show what was just written/);
    }),
  );
});

describe("a permanent refusal", () => {
  const passRole = (detail?: Record<string, string>): Refusal => ({
    status: 403,
    code: "AccessDenied",
    message: "The caller is not authorized to perform ram:PassRole on the role",
    detail,
  });
  it.each<[string, string, Refusal]>([
    ["RAM denies the caller", "AttachPolicyToRole", { status: 403, code: "NoPermission" }],
    ["RAM denies the caller", "CreateRole", { status: 403, code: "NoPermission" }],
    ["RAM denies the caller", "CreatePolicy", { status: 403, code: "NoPermission" }],
    ["RAM is at its limit", "CreatePolicy", { status: 409, code: "LimitExceeded.Policy" }],
    ["FC denies the caller", "CreateFunction", passRole()],
    [
      "FC names the denied action",
      "CreateFunction",
      { ...passRole({ AuthAction: "ram:PassRole", PolicyType: "ImplicitDeny" }), message: "" },
    ],
    ["FC refuses the settings", "CreateFunction", { status: 400, code: "InvalidArgument" }],
  ])("is not repeated: %s (%s)", (_, action, refusal) =>
    inCloud(async (w) => {
      const app = Effect.gen(function* () {
        const bucket = yield* OSS.Bucket("Uploads", { bucketName: "uploads-test" });
        yield* FC.Function(
          "App",
          Effect.gen(function* () {
            yield* OSS.GetObject(bucket);
            return { ...nodeFunction, functionName: "app" };
          }).pipe(Effect.provide(OSS.GetObjectHttp)),
        );
      });
      w.cloud.faults.set(action, [refusal]);
      await expect(w.deploy(app)).rejects.toThrow(refusal.code);
      expect(count(w, action)).toBe(1);
      // Nothing is left of the attempt, and the next one starts fresh.
      expect(empty(w)).toBe(true);
      await w.deploy(app);
      expect(w.grantsOf("app")).toHaveLength(1);
    })(),
  );
  it(
    "is not repeated when the function keeps its role",
    inCloud(async (w) => {
      let memorySize = 256;
      const app = Effect.suspend(() =>
        FC.Function("App", { ...nodeFunction, functionName: "app", memorySize }),
      );
      await w.deploy(app);
      memorySize = 512;
      w.cloud.faults.set("UpdateFunction", [{ status: 403, code: "AccessDenied" }]);
      await expect(w.deploy(app)).rejects.toThrow(/AccessDenied/);
      expect(count(w, "UpdateFunction")).toBe(1);
    }),
  );
});

describe("PropagationRetry", () => {
  /** Run a request that is always pending, and count its attempts. */
  const attempts = (layer?: Layer.Layer<never>) =>
    Effect.gen(function* () {
      const environment = Aliyun.AliyunEnvironment.layer({
        accessKeyId: "test",
        accessKeySecret: Redacted.make("test"),
      }).pipe(Layer.provide(FetchHttpClient.layer));
      const c = yield* Effect.flatMap(Aliyun.AliyunEnvironment, (client) => client()).pipe(
        Effect.provide(layer ? environment.pipe(Layer.provide(layer)) : environment),
      );
      let tries = 0;
      const request = Effect.suspend(() => {
        tries++;
        return Effect.fail("pending");
      });
      const fiber = yield* Effect.forkChild(Effect.flip(whilePropagating(c, request, () => true)));
      yield* TestClock.adjust("10 minutes");
      expect(yield* Fiber.join(fiber)).toBe("pending");
      return tries;
    }).pipe(Effect.provide(TestClock.layer()), Effect.runPromise);
  it("ends after seven tries by default, and as the provider layer says otherwise", async () => {
    expect(await attempts()).toBe(7);
    const patient = Layer.succeed(Aliyun.PropagationRetry, { interval: "1 second", times: 2 });
    expect(await attempts(patient)).toBe(3);
  });
});
