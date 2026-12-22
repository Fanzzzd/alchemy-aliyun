import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import * as Aliyun from "../src/index.ts";
import { adopting } from "./network.ts";
import { failure, inCloud, nodeFunction, permissions, type World } from "./world.ts";

const { FC, OSS, RAM } = Aliyun;
const refused = { status: 400, code: "InvalidArgument" };
const broken = { status: 500, code: "InternalServerError" };
const ARN = "acs:fc:cn-hongkong:123456:functions/";
/** Every trigger of every function, by its path. */
const triggers = (w: World) =>
  Object.fromEntries(
    [...w.cloud.fc].flatMap(([path, row]) => {
      const name = path.split("/functions/")[1];
      return name?.includes("/triggers/") ? [[name.replace("/triggers", ""), row]] : [];
    }),
  );
const configOf = (w: World) =>
  Object.values(triggers(w)).map((row) => JSON.parse(String(row.triggerConfig)));
/** The changes to RAM and to triggers, in order. */
const changes = (w: World, since: number) =>
  w.cloud.actions
    .slice(since)
    .filter((a) => /(Role|Policy|PolicyVersion|Trigger)$/.test(a) && !/^(Get|List)/.test(a));

type Change = Partial<Omit<Aliyun.OSS.BucketEventSourceProps, "bucket" | "function">> & {
  from?: "a" | "b";
  to?: "one" | "two";
};
/** Two buckets, two functions, and an event source between two of them. */
const wired = (change: Change | undefined) =>
  Effect.gen(function* () {
    const fn = (id: string, functionName: string) =>
      FC.Function(id, { ...nodeFunction, functionName });
    const buckets = {
      a: yield* OSS.Bucket("BucketA", { bucketName: "uploads-a" }),
      b: yield* OSS.Bucket("BucketB", { bucketName: "uploads-b" }),
    };
    const functions = { one: yield* fn("One", "one"), two: yield* fn("Two", "two") };
    if (!change) return;
    const { from = "a", to = "one", ...props } = change;
    return yield* OSS.BucketEventSource("Uploads", {
      bucket: buckets[from],
      function: functions[to],
      ...props,
    });
  });
/** Functions without permissions have a role too. */
const others = (w: World) =>
  Object.keys(permissions(w).roles).filter((name) => !name.includes("uploads"));
const own = (w: World) => {
  const { roles, policies } = permissions(w);
  const mine = Object.entries(roles).filter(([name]) => name.includes("uploads"));
  return { roles: mine, policies: Object.values(policies) };
};
const nothing = { roles: [], policies: [] };

describe("BucketEventSource", () => {
  it(
    "calls a function for a bucket with a role that can do nothing else",
    inCloud(async (w) => {
      const { outputs } = await w.deploy(wired({}));
      const [[path, trigger]] = Object.entries(triggers(w));
      expect(path).toMatch(/^one\/world-uploads-/);
      const [[roleName, attached]] = own(w).roles;
      expect(trigger).toMatchObject({
        triggerType: "oss",
        sourceArn: "acs:oss:cn-hongkong:123456:uploads-a",
        invocationRole: "acs:ram::123456:role/" + roleName,
        qualifier: "LATEST",
      });
      expect(configOf(w)).toEqual([
        { events: ["oss:ObjectCreated:*"], filter: { key: { prefix: "", suffix: "" } } },
      ]);
      expect(attached).toHaveLength(1);
      expect(own(w).policies).toEqual([
        [{ Effect: "Allow", Action: ["fc:InvokeFunction"], Resource: [ARN + "one"] }],
      ]);
      const role = w.cloud.ram.roles.get(roleName);
      expect(JSON.parse(String(role?.AssumeRolePolicyDocument))).toEqual({
        Version: "1",
        Statement: [
          {
            Effect: "Allow",
            Action: ["sts:AssumeRole"],
            Principal: { Service: ["oss.aliyuncs.com"] },
          },
        ],
      });
      expect(outputs).toMatchObject({
        bucketName: "uploads-a",
        functionName: "one",
        triggerId: trigger.triggerId,
        qualifier: "LATEST",
        region: "cn-hongkong",
        permissions: { roleName, managedRole: true },
      });
      expect((await w.deploy(wired({}))).summary).toMatchObject({ noop: 5 });
      expect(await w.drifted(wired({}))).toEqual([]);
      // Taking the declaration out is enough to be rid of the role and its policy as well.
      await w.deploy(wired(undefined));
      expect([triggers(w), own(w)]).toEqual([{}, nothing]);
      await w.destroy(wired(undefined));
      expect(permissions(w)).toEqual({ roles: {}, policies: {} });
    }),
  );
  it(
    "changes its events, filter and version in place, and keeps its role",
    inCloud(async (w) => {
      await w.deploy(wired({}));
      const before = own(w);
      const since = w.cloud.actions.length;
      const change: Change = {
        events: ["oss:ObjectRemoved:DeleteObject", "oss:ObjectCreated:PutObject"],
        prefix: "in/",
        suffix: ".png",
        qualifier: "live",
      };
      expect(await w.deploy(wired(change))).toMatchObject({
        summary: { update: 1 },
        outputs: { qualifier: "live" },
      });
      expect(changes(w, since)).toEqual(["AttachPolicyToRole", "UpdateTrigger"]);
      expect(configOf(w)).toEqual([
        {
          events: ["oss:ObjectCreated:PutObject", "oss:ObjectRemoved:DeleteObject"],
          filter: { key: { prefix: "in/", suffix: ".png" } },
        },
      ]);
      expect(own(w)).toEqual(before);
      // Neither the order of the events nor a second mention of one is a change.
      const same: Change["events"] = [
        "oss:ObjectCreated:PutObject",
        "oss:ObjectRemoved:DeleteObject",
        "oss:ObjectCreated:PutObject",
      ];
      expect((await w.deploy(wired({ ...change, events: same }))).summary).toMatchObject({
        noop: 5,
      });
      await w.deploy(wired({}));
      expect(configOf(w)[0].filter).toEqual({ key: { prefix: "", suffix: "" } });
      expect(Object.values(triggers(w))).toMatchObject([{ qualifier: "LATEST" }]);
    }),
  );
  it(
    "is replaced for another bucket or function, and leaves nothing of the old one",
    inCloud(async (w) => {
      await w.deploy(wired({ triggerName: "uploads" }));
      const move = async (change: Change) => {
        const since = w.cloud.actions.length;
        expect((await w.deploy(wired(change))).summary).toMatchObject({ replace: 1 });
        expect(own(w).policies).toHaveLength(1);
        expect(own(w).roles).toHaveLength(1);
        return changes(w, since).filter((action) => action.endsWith("Trigger"));
      };
      // The name is taken on the same function, and the events of the same bucket are, too.
      const taken = ["DeleteTrigger", "CreateTrigger"];
      expect(await move({ triggerName: "uploads", from: "b" })).toEqual(taken);
      // Without a name in its props a trigger keeps the one it has.
      expect((await w.deploy(wired({ from: "b", prefix: "in/" }))).summary).toMatchObject({
        update: 1,
      });
      expect(Object.keys(triggers(w))).toEqual(["one/uploads"]);
      expect(await move({ from: "b", to: "two" })).toEqual(taken);
      expect(own(w).policies[0][0].Resource).toEqual([ARN + "two"]);
      expect(await move({ to: "one" })).toEqual(["CreateTrigger", "DeleteTrigger"]);
      expect(own(w).policies[0][0].Resource).toEqual([ARN + "one"]);
      expect(Object.keys(triggers(w))).toEqual([expect.stringMatching(/^one\/world-uploads-/)]);
      await w.destroy(wired({}));
      expect(permissions(w)).toEqual({ roles: {}, policies: {} });
    }),
  );
  it(
    "leaves no role and no policy behind when its create is refused",
    inCloud(async (w) => {
      await w.deploy(wired(undefined));
      const before = permissions(w);
      w.cloud.faults.set("CreateTrigger", [refused]);
      expect(await failure(w, wired({}))).toContain("InvalidArgument");
      expect(w.cloud.actions).toContain("AttachPolicyToRole");
      expect([permissions(w), triggers(w)]).toEqual([before, {}]);
      w.cloud.faults.set("AttachPolicyToRole", [{ status: 403, code: "NoPermission" }]);
      expect(await failure(w, wired({}))).toContain("NoPermission");
      expect(permissions(w)).toEqual(before);
      expect(w.count("CreateTrigger")).toBe(1);
      await w.deploy(wired({}));
      expect(own(w).policies).toHaveLength(1);
    }),
  );
  it(
    "reports the refusal and not the failure of the cleanup, which the next destroy finishes",
    inCloud(async (w) => {
      w.cloud.faults.set("CreateTrigger", [refused]);
      w.cloud.faults.set("DetachPolicyFromRole", [{ status: 403, code: "NoPermission" }]);
      expect(await failure(w, wired({}))).toContain("InvalidArgument");
      expect(own(w).roles).toHaveLength(1);
      await w.destroy(wired({}));
      expect(permissions(w)).toEqual({ roles: {}, policies: {} });
      expect(w.count("DeleteTrigger")).toBe(0);
    }),
  );
  it(
    "keeps the role while nobody knows whether the trigger is there",
    inCloud(async (w) => {
      // The trigger exists, and every answer says that the server failed.
      w.cloud.faults.set("CreateTrigger", [{ ...broken, applied: true }]);
      expect(await failure(w, wired({}))).toContain("InternalServerError");
      expect(w.count("CreateTrigger")).toBe(1);
      expect([Object.keys(triggers(w)).length, own(w).roles.length]).toEqual([1, 1]);
      await w.deploy(wired({}));
      expect(w.count("CreateTrigger")).toBe(1);
      expect(own(w).policies).toHaveLength(1);
      await w.destroy(wired({}));
      expect([triggers(w), permissions(w)]).toEqual([{}, { roles: {}, policies: {} }]);

      // The same without the trigger: a destroy still finds the role.
      w.cloud.faults.set("CreateTrigger", [broken]);
      expect(await failure(w, wired({}))).toContain("InternalServerError");
      expect([Object.keys(triggers(w)).length, own(w).roles.length]).toEqual([0, 1]);
      await w.destroy(wired({}));
      expect(permissions(w)).toEqual({ roles: {}, policies: {} });
    }),
  );
  it(
    "waits a while for Function Compute to know the new role, and not for anything else",
    inCloud(async (w) => {
      const pending = { status: 400, code: "InvalidInvocationRole" };
      const denied = { status: 403, code: "AccessDenied" };
      w.cloud.faults.set("CreateTrigger", [denied, denied]);
      await w.deploy(wired({}));
      expect(w.count("CreateTrigger")).toBe(3);
      await w.destroy(wired({}));
      w.cloud.faults.set("CreateTrigger", Array(20).fill(denied));
      const before = w.count("CreateTrigger");
      expect(await failure(w, wired({}))).toContain("AccessDenied");
      expect(w.count("CreateTrigger")).toBe(before + 7);
      expect(own(w)).toEqual(nothing);
      w.cloud.faults.set("CreateTrigger", []);
      await w.deploy(wired({}));
      // A role that has been in use since is not a new one.
      const updates = w.count("UpdateTrigger");
      w.cloud.faults.set("UpdateTrigger", [pending]);
      expect(await failure(w, wired({ prefix: "in/" }))).toContain("InvalidInvocationRole");
      expect(w.count("UpdateTrigger")).toBe(updates + 1);
      expect(own(w).policies).toHaveLength(1);
    }),
  );
  it(
    "is as it was when an update is refused",
    inCloud(async (w) => {
      await w.deploy(wired({}));
      const before = [permissions(w), triggers(w)];
      w.cloud.faults.set("UpdateTrigger", [refused]);
      expect(await failure(w, wired({ prefix: "in/" }))).toContain("InvalidArgument");
      expect([permissions(w), triggers(w)]).toEqual(before);
      await w.deploy(wired({ prefix: "in/" }));
      expect(configOf(w)[0].filter.key.prefix).toBe("in/");
    }),
  );
  /** A trigger that somebody made for the bucket by hand, with a role of their own. */
  const byHand = (change: Change | undefined, sourceBucket = "uploads-a") =>
    Effect.gen(function* () {
      const role = yield* RAM.Role("Hand", { roleName: "hand", trustService: "oss.aliyuncs.com" });
      const stack = yield* wired(change);
      return { stack, role, sourceBucket };
    });
  const makeByHand = (w: World, sourceBucket = "uploads-a") =>
    w.cloud.fc.set("/2023-03-30/functions/one/triggers/uploads", {
      triggerName: "uploads",
      triggerId: "by-hand",
      triggerType: "oss",
      sourceArn: "acs:oss:cn-hongkong:123456:" + sourceBucket,
      invocationRole: "acs:ram::123456:role/hand",
      qualifier: "LATEST",
      triggerConfig: JSON.stringify({
        events: ["oss:ObjectCreated:*"],
        filter: { key: { prefix: "", suffix: "" } },
      }),
    });
  it(
    "takes over a trigger for the same bucket when told to, and gives it a role of its own",
    inCloud(async (w) => {
      await w.deploy(byHand(undefined));
      makeByHand(w);
      const stack = byHand({ triggerName: "uploads", prefix: "in/" });
      expect(await failure(w, stack)).toContain("not owned");
      expect(triggers(w)["one/uploads"].invocationRole).toBe("acs:ram::123456:role/hand");
      expect(own(w)).toEqual(nothing);
      expect(await adopting(w, stack)).toBe("adopted");
      expect(triggers(w)["one/uploads"]).toMatchObject({
        triggerId: "by-hand",
        invocationRole: expect.stringContaining("role/world-uploads-"),
      });
      expect(w.count("CreateTrigger")).toBe(0);
      // The role from before is not the one of this event source.
      expect(others(w)).toContain("hand");
      await w.destroy(stack);
      expect([triggers(w), permissions(w)]).toEqual([{}, { roles: {}, policies: {} }]);
    }),
  );
  it(
    "never touches another trigger of the same name",
    inCloud(async (w) => {
      await w.deploy(byHand(undefined));
      makeByHand(w, "uploads-b");
      const stack = byHand({ triggerName: "uploads" });
      for (const attempt of [failure, adopting])
        expect(await attempt(w, stack)).toContain(
          "The function one already has another trigger with the name uploads",
        );
      expect(own(w)).toEqual(nothing);
      const kept = triggers(w);
      // It came while the role of this event source was already there.
      await w.deploy(byHand({ triggerName: "other" }));
      expect(own(w).roles).toHaveLength(1);
      const path = "/2023-03-30/functions/one/triggers/";
      w.cloud.fc.set(path + "other", { ...w.cloud.fc.get(path + "uploads"), triggerId: "theirs" });
      expect(await w.drifted(byHand({ triggerName: "other" }))).toEqual(["Uploads"]);
      expect(await failure(w, byHand({ triggerName: "other", prefix: "a" }))).toContain(
        "already has another trigger with the name other",
      );
      await w.deploy(byHand(undefined));
      expect(triggers(w)).toMatchObject({ ...kept, "one/other": { triggerId: "theirs" } });
      expect([w.count("DeleteTrigger"), own(w)]).toEqual([0, nothing]);
    }),
  );
  const bucketB = "acs:oss:cn-hongkong:123456:uploads-b";
  const path = "/2023-03-30/functions/one/triggers/uploads";
  /** Somebody puts another trigger in the place of the one that is there. */
  const swap = (w: World, change: Record<string, string>) =>
    w.cloud.fc.set(path, { ...w.cloud.fc.get(path), ...change });
  it.each([
    ["another ID and bucket", { triggerId: "theirs", sourceArn: bucketB }],
    ["another ID", { triggerId: "theirs" }],
    ["another bucket", { sourceArn: bucketB }],
    ["a bucket elsewhere", { sourceArn: "acs:oss:cn-shanghai:123456:uploads-a" }],
    ["a bucket of another account", { sourceArn: "acs:oss:cn-hongkong:654321:uploads-a" }],
    ["another type", { triggerType: "http" }],
  ])("does not take a trigger with its role for its own if it has %s", (_, change) =>
    inCloud(async (w) => {
      const source = { triggerName: "uploads" };
      await w.deploy(wired(source));
      const before = own(w);
      expect(before.roles).toHaveLength(1);
      expect(before.policies).toHaveLength(1);
      swap(w, change);
      const theirs = structuredClone(triggers(w));
      expect(theirs["one/uploads"].invocationRole).toContain("role/world-uploads-");
      expect(await w.drifted(wired(source))).toEqual(["Uploads"]);
      expect(await failure(w, wired({ ...source, prefix: "in/" }))).toContain(
        "already has another trigger with the name uploads",
      );
      await w.deploy(wired(undefined));
      expect(triggers(w)).toEqual(theirs);
      expect([
        w.count("UpdateTrigger"),
        w.count("DeleteTrigger"),
        w.count("DetachPolicyFromRole"),
        w.count("DeleteRole"),
        w.count("DeletePolicy"),
      ]).toEqual([0, 0, 0, 0, 0]);
      // The replacement trigger still references the managed role, so its role and policy stay usable.
      expect(own(w)).toEqual(before);
    })(),
  );
  it.each([
    ["another bucket", { triggerId: "theirs", sourceArn: bucketB }],
    ["another type", { triggerId: "theirs", triggerType: "http" }],
  ])(
    "does not go on with a trigger with its role after a failed create if it has %s",
    (_, change) =>
      inCloud(async (w) => {
        const source = { triggerName: "uploads" };
        w.cloud.faults.set("CreateTrigger", [{ ...broken, applied: true }]);
        expect(await failure(w, wired(source))).toContain("InternalServerError");
        const before = own(w);
        expect(before.roles).toHaveLength(1);
        expect(before.policies).toHaveLength(1);
        swap(w, change);
        const theirs = structuredClone(triggers(w));
        for (const attempt of [failure, adopting])
          expect(await attempt(w, wired(source))).toContain("already has another trigger");
        await w.deploy(wired(undefined));
        expect(triggers(w)).toEqual(theirs);
        expect([
          w.count("UpdateTrigger"),
          w.count("DeleteTrigger"),
          w.count("DetachPolicyFromRole"),
          w.count("DeleteRole"),
          w.count("DeletePolicy"),
        ]).toEqual([0, 0, 0, 0, 0]);
        expect(own(w)).toEqual(before);
      })(),
  );
  it(
    "gives its trigger the role back that somebody changed",
    inCloud(async (w) => {
      await w.deploy(wired({ triggerName: "uploads" }));
      const { invocationRole } = triggers(w)["one/uploads"];
      swap(w, { invocationRole: "acs:ram::123456:role/hand" });
      await w.deploy(wired({ triggerName: "uploads", prefix: "in/" }));
      expect(triggers(w)["one/uploads"]).toMatchObject({ invocationRole });
      await w.destroy(wired({ triggerName: "uploads" }));
      expect(triggers(w)).toEqual({});
    }),
  );
  it(
    "refuses what cannot work before it creates a role",
    inCloud(async (w) => {
      type Props = Aliyun.OSS.BucketEventSourceProps;
      const good: Props = {
        bucket: { bucketName: "uploads-a" },
        function: { functionName: "one" },
      };
      const events = (event: string) => [event] as unknown as Props["events"];
      const wrong: [Partial<Props>, string][] = [
        [{ bucket: { bucketName: "*" } }, "Invalid bucket name"],
        [{ function: { functionName: "*" } }, "Invalid function name"],
        [{ function: { functionName: "a/../b" } }, "Invalid function name"],
        [{ triggerName: "a b" }, "Invalid trigger name"],
        [{ events: [] as unknown as Props["events"] }, "The events of a bucket look like"],
        [{ events: events("oss:*") }, "The events of a bucket look like"],
        [{ events: events("s3:ObjectCreated:*") }, "The events of a bucket look like"],
        [
          { bucket: { bucketName: "uploads-a", region: "cn-shanghai" } },
          "have to be in cn-hongkong together",
        ],
        [
          { function: { functionName: "one", region: "cn-shanghai" }, region: "cn-hongkong" },
          "have to be in cn-hongkong together",
        ],
        [{ function: { functionName: "one", arn: "one" } }, "Malformed ACS resource name"],
        [{ function: { functionName: "one", arn: ARN + "two" } }, "is " + ARN + "one and not"],
        [
          { function: { functionName: "one", arn: "acs:fc:cn-hongkong:654321:functions/one" } },
          "is " + ARN + "one and not",
        ],
      ];
      for (const [change, message] of wrong)
        expect(
          await failure(w, OSS.BucketEventSource("Uploads", { ...good, ...change })),
        ).toContain(message);
      expect(permissions(w)).toEqual({ roles: {}, policies: {} });
      await w.destroy(OSS.BucketEventSource("Uploads", good));
    }),
  );
  it(
    "takes a bucket and a function that are not in the stack",
    inCloud(async (w) => {
      await w.deploy(wired(undefined));
      const outside = Effect.gen(function* () {
        yield* wired(undefined);
        return yield* OSS.BucketEventSource("Uploads", {
          bucket: { bucketName: "uploads-a" },
          function: { functionName: "one", arn: ARN + "one" },
        });
      });
      expect((await w.deploy(outside)).outputs).toMatchObject({ functionName: "one" });
      const twice = Effect.gen(function* () {
        yield* outside;
        yield* OSS.BucketEventSource("Again", {
          bucket: { bucketName: "uploads-a" },
          function: { functionName: "two" },
        });
      });
      const before = permissions(w);
      expect(await failure(w, twice)).toContain("OverlappingEventSource");
      expect(permissions(w)).toEqual(before);
    }),
  );
});
