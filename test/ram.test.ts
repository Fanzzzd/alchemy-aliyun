import { describe, expect, it } from "vitest";
import * as Alchemist from "alchemy/Alchemist";
import * as Alchemy from "alchemy";
import { Effect, Redacted } from "effect";
import { randomUUID } from "node:crypto";
import * as Aliyun from "../src/index.ts";
import { execute, inCloud, type World } from "./world.ts";

const { RAM } = Aliyun;
const read = (bucket: string): Aliyun.RAM.RamPolicyDocument => ({
  Version: "1",
  Statement: [
    { Effect: "Allow", Action: "oss:GetObject", Resource: Aliyun.Arn.ossArn(bucket, "*") },
  ],
});
type Resources = Parameters<World["deploy"]>[0];
const failure = (w: World, resource: Resources) =>
  w.deploy(resource).then(
    () => "deployed",
    (e: unknown) => String(e),
  );

describe("RAM resources", () => {
  it(
    "create, stay, update, report drift, replace and leave nothing behind",
    inCloud(async (w) => {
      let revision = 1;
      const stack = Effect.gen(function* () {
        const later = revision >= 2;
        const role = yield* RAM.Role("Role", {
          trustService: later ? ["fc.aliyuncs.com", "ecs.aliyuncs.com"] : "fc.aliyuncs.com",
          description: later ? undefined : "first",
          maxSessionDuration: later ? 7200 : undefined,
        });
        const policy = yield* RAM.Policy("Policy", {
          policyName: revision >= 3 ? "read-two" : "read-one",
          document: read(later ? "two" : "one"),
          description: "revision",
        });
        const user = yield* RAM.User("User", {
          userName: "robot",
          displayName: later ? undefined : "Robot",
          comments: later ? undefined : "first",
        });
        yield* RAM.RolePolicyAttachment("RolePolicy", {
          roleName: role.roleName,
          policyName: policy.policyName,
        });
        yield* RAM.RolePolicyAttachment("RoleSystem", {
          roleName: role.roleName,
          policyName: "AliyunLogReadOnlyAccess",
          policyType: "System",
        });
        yield* RAM.UserPolicyAttachment("UserPolicy", {
          userName: user.userName,
          policyName: policy.policyName,
        });
        const key = yield* RAM.AccessKey("Key", {
          userName: user.userName,
          status: later ? "Inactive" : "Active",
        });
        return { role, policy, user, key };
      });
      w.cloud.ram.system.set("AliyunLogReadOnlyAccess", read("system"));
      const first = await w.deploy(stack);
      expect(first.summary.create).toBe(7);
      expect(first.outputs).toMatchObject({
        role: {
          roleId: expect.any(String),
          roleName: expect.stringMatching(/^world-role-test-/),
          arn: expect.stringMatching(/^acs:ram::123456:role\/world-role-test-/),
          assumeRolePolicyDocument: {
            Statement: [{ Principal: { Service: ["fc.aliyuncs.com"] } }],
          },
          description: "first",
          maxSessionDuration: 3600,
        },
        policy: {
          policyName: "read-one",
          policyType: "Custom",
          defaultVersion: "v1",
          document: { Statement: [{ Resource: ["acs:oss:*:*:one/*"] }] },
        },
        user: {
          userId: expect.any(String),
          userName: "robot",
          displayName: "Robot",
          arn: "acs:ram::123456:user/robot",
        },
        key: { accessKeyId: expect.any(String), status: "Active" },
      });
      const [role] = w.cloud.ram.roles.values();
      const user = w.cloud.ram.users.get("robot");
      expect([...role.attached].toSorted()).toEqual([
        "Custom:read-one",
        "System:AliyunLogReadOnlyAccess",
      ]);
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 7, update: 0 });
      const drifted = async () =>
        (await w.drift(stack)).resources
          .filter((r) => r.status !== "in-sync")
          .map((r) => r.logicalId);
      expect(await drifted()).toEqual([]);
      role.Description = "edited";
      user?.attached.clear();
      expect((await drifted()).toSorted()).toEqual(["Role", "UserPolicy"]);

      revision = 2;
      const second = await w.deploy(stack);
      expect(second.summary).toMatchObject({ update: 4, noop: 3, replace: 0 });
      expect(second.outputs).toMatchObject({
        role: { description: "", maxSessionDuration: 7200 },
        policy: { defaultVersion: "v2" },
        user: { displayName: "robot", comments: "" },
        key: { status: "Inactive" },
      });
      user?.attached.add("Custom:read-one");
      revision = 3;
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 3 });
      expect([...w.cloud.ram.policies.keys()]).toEqual(["read-two"]);
      expect([...role.attached].toSorted()).toEqual([
        "Custom:read-two",
        "System:AliyunLogReadOnlyAccess",
      ]);
      await w.destroy(stack);
      expect(w.cloud.ram.users.size + w.cloud.ram.roles.size + w.cloud.ram.policies.size).toBe(0);
    }),
  );
  it(
    "manage a group, its members and its policies",
    inCloud(async (w) => {
      let revision = 1;
      const stack = Effect.gen(function* () {
        const later = revision >= 2;
        const policy = yield* RAM.Policy("Policy", { policyName: "read", document: read("one") });
        const user = yield* RAM.User("User", { userName: "robot" });
        const group = yield* RAM.Group("Group", {
          groupName: revision >= 3 ? "auditors" : undefined,
          comments: later ? "Reads reports" : undefined,
        });
        yield* RAM.GroupMembership("Member", {
          groupName: group.groupName,
          userName: user.userName,
        });
        yield* RAM.GroupPolicyAttachment("GroupPolicy", {
          groupName: group.groupName,
          policyName: policy.policyName,
        });
        yield* RAM.GroupPolicyAttachment("GroupSystem", {
          groupName: group.groupName,
          policyName: "AliyunLogReadOnlyAccess",
          policyType: "System",
        });
        yield* RAM.AccessKey("Key", { userName: user.userName });
        return group;
      });
      w.cloud.ram.system.set("AliyunLogReadOnlyAccess", read("system"));
      const { groups, users } = w.cloud.ram;
      const first = await w.deploy(stack);
      expect(first.summary.create).toBe(7);
      const [[name, group]] = groups;
      expect(first.outputs).toMatchObject({
        groupId: group.id,
        groupName: expect.stringMatching(/^world-group-test-/),
        comments: "",
      });
      expect([...group.members]).toEqual(["robot"]);
      expect([...group.attached].toSorted()).toEqual([
        "Custom:read",
        "System:AliyunLogReadOnlyAccess",
      ]);
      expect(users.get("robot")?.attached.size).toBe(0);
      // The user may do what the group may, and nothing else.
      const [[accessKeyId, { secret }]] = users.get("robot")?.keys ?? [];
      const asRobot = (bucketName: string) =>
        w.runWith(
          {
            ALIBABA_CLOUD_ACCESS_KEY_ID: accessKeyId,
            ALIBABA_CLOUD_ACCESS_KEY_SECRET: secret,
            ALIBABA_CLOUD_ENDPOINT_OVERRIDE: w.cloud.credentials.endpointOverride,
          },
          Effect.gen(function* () {
            const head = yield* Aliyun.OSS.HeadObject({ bucketName });
            return yield* Effect.flip(head({ key: "a" }));
          }),
        );
      expect(await asRobot("one")).toMatchObject({ code: "NoSuchBucket" });
      expect(await asRobot("two")).toMatchObject({ code: "AccessDenied" });

      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 7 });
      const drifted = async () =>
        (await w.drift(stack)).resources
          .filter((r) => r.status !== "in-sync")
          .map((r) => r.logicalId)
          .toSorted();
      expect(await drifted()).toEqual([]);
      group.Comments = "edited";
      group.members.clear();
      group.attached.delete("Custom:read");
      expect(await drifted()).toEqual(["Group", "GroupPolicy", "Member"]);
      group.members.add("robot");
      group.attached.add("Custom:read");

      revision = 2;
      expect((await w.deploy(stack)).summary).toMatchObject({ update: 1, noop: 6 });
      expect(groups.get(name)?.Comments).toBe("Reads reports");
      revision = 3;
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 4 });
      expect([...groups.keys()]).toEqual(["auditors"]);
      expect([...(groups.get("auditors")?.members ?? [])]).toEqual(["robot"]);
      expect(groups.get("auditors")?.attached.size).toBe(2);
      await w.destroy(stack);
      expect(groups.size + users.size + w.cloud.ram.policies.size).toBe(0);
    }),
  );
  it(
    "prune the oldest version of a policy when RAM's limit of five is reached",
    inCloud(async (w) => {
      let bucket = 0;
      const stack = Effect.suspend(() =>
        RAM.Policy("Policy", { policyName: "read", document: read("bucket-" + bucket) }),
      );
      for (bucket = 1; bucket <= 5; bucket++) await w.deploy(stack);
      const versions = () => w.cloud.ram.policies.get("read")?.versions ?? [];
      expect(versions()).toHaveLength(5);
      // Someone rolled back to the oldest version by hand. It is in use, so it stays.
      for (const v of versions()) v.IsDefaultVersion = v.VersionId === "v1";
      for (bucket = 6; bucket <= 7; bucket++) await w.deploy(stack);
      expect(versions().map((v) => v.VersionId)).toHaveLength(5);
      expect(versions().find((v) => v.IsDefaultVersion)).toMatchObject({
        VersionId: "v7",
        PolicyDocument: expect.stringContaining("bucket-7"),
      });
      expect(versions().map((v) => v.VersionId)).not.toContain("v2");
      await w.destroy(stack);
      expect(w.cloud.ram.policies.size).toBe(0);
    }),
  );
  it(
    "do not take over what exists, unless told to adopt it",
    inCloud(async (w) => {
      const stack = RAM.Role("Role", { roleName: "shared", trustService: "fc.aliyuncs.com" });
      await w.deploy(stack);
      const [shared] = w.cloud.ram.roles.values();
      const other = Alchemy.Stack(
        "Other",
        { providers: Aliyun.providers(w.cloud.credentials), state: Alchemy.inMemoryState() },
        stack.pipe(Effect.asVoid),
      );
      const deploy = (adopt: boolean) =>
        execute(
          Alchemist.plan({ stack: other, stage: "test", operation: "deploy", adopt }).pipe(
            Effect.flatMap(Alchemist.apply),
          ),
        );
      await expect(deploy(false)).rejects.toThrow();
      await deploy(true);
      expect([...w.cloud.ram.roles.values()]).toEqual([shared]);
    }),
  );
  it(
    "refuse what RAM would refuse, with a reason",
    inCloud(async (w) => {
      const trustService = "fc.aliyuncs.com";
      const cases: [RegExp, Resources][] = [
        [/Invalid RAM role name/, RAM.Role("A", { roleName: "a_b", trustService })],
        [/Invalid RAM user name/, RAM.User("B", { userName: "a b" })],
        [/Invalid RAM group name/, RAM.Group("G", { groupName: "a b" })],
        [/Invalid RAM policy name/, RAM.Policy("C", { policyName: "a_b", document: read("a") })],
        [/either assumeRolePolicyDocument or trustService/, RAM.Role("D", {} as never)],
        [
          /RAM allows 6144/,
          RAM.Policy("E", {
            document: {
              Version: "1",
              Statement: Array.from({ length: 60 }, (_, i) => ({
                Effect: "Allow",
                Action: "oss:GetObject",
                Resource: Aliyun.Arn.ossArn("bucket-with-a-rather-long-name-" + i, "*"),
              })),
            },
          }),
        ],
        [
          /Invalid RAM policy document/,
          RAM.Policy("F", {
            document: {
              Version: "1",
              Statement: [{ Effect: "Allow", Action: "oss:GetObject", Resource: "my-bucket" }],
            },
          }),
        ],
      ];
      for (const [message, resource] of cases) expect(await failure(w, resource)).toMatch(message);
      expect(w.cloud.actions.filter((a) => a.startsWith("Create"))).toEqual([]);
    }),
  );
  it(
    "finish a create that failed halfway on the next deploy",
    inCloud(async (w) => {
      const { users, groups, roles, policies } = w.cloud.ram;
      // One at a time, since a failure interrupts whatever deploys beside it.
      const cases: [string, Resources, ReadonlyMap<string, unknown>][] = [
        ["GetUser", RAM.User("User", { comments: "robot" }), users],
        ["GetGroup", RAM.Group("Group", { comments: "robots" }), groups],
        ["GetRole", RAM.Role("Role", { trustService: "fc.aliyuncs.com" }), roles],
        ["GetPolicy", RAM.Policy("Policy", { document: read("a") }), policies],
      ];
      for (const [lookup, resource, created] of cases) {
        w.cloud.faults.set(lookup, [undefined, 400]);
        expect(await failure(w, resource)).toMatch(lookup);
        expect(created.size).toBe(1);
        await w.deploy(resource);
        expect(created.size).toBe(1);
        await w.destroy(resource);
        expect(created.size).toBe(0);
      }
    }),
  );
  it(
    "do not leave an access key behind that state never got to know",
    inCloud(async (w) => {
      const user = RAM.User("User", { userName: "robot" });
      const stack = Effect.gen(function* () {
        const { userName } = yield* user;
        yield* RAM.AccessKey("Key", { userName, status: "Inactive" });
      });
      w.cloud.faults.set("UpdateAccessKey", [400]);
      expect(await failure(w, stack)).toMatch(/UpdateAccessKey/);
      const keys = w.cloud.ram.users.get("robot")?.keys;
      expect(keys?.size).toBe(0);
      await w.deploy(stack);
      expect([...(keys?.values() ?? [])]).toMatchObject([{ Status: "Inactive" }]);
    }),
  );
  it(
    "seal the secret of an access key in OSS state",
    inCloud(async (w) => {
      const stack = Alchemy.Stack(
        "Keys",
        {
          providers: Aliyun.providers(w.cloud.credentials),
          state: Aliyun.state({
            autoBootstrap: true,
            credentials: w.cloud.credentials,
            encryption: Redacted.make(randomUUID()),
          }),
        },
        Effect.gen(function* () {
          const user = yield* RAM.User("User", { userName: "robot" });
          yield* RAM.AccessKey("Key", { userName: user.userName });
        }),
      );
      const deploy = () =>
        execute(
          Effect.gen(function* () {
            const plan = yield* Alchemist.plan({ stack, stage: "test", operation: "deploy" });
            yield* Alchemist.apply(plan);
            return plan.summary;
          }),
        );
      expect((await deploy()).create).toBe(2);
      const [key] = w.cloud.ram.users.get("robot")?.keys.values() ?? [];
      const stored = [...w.cloud.buckets.values()].flatMap((b) => [...b.objects.values()]).join("");
      expect(stored).toContain("__sealed__");
      expect(stored).not.toContain(key.secret);
      expect((await deploy()).noop).toBe(2);
    }),
  );
});
