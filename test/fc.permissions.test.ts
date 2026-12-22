import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import * as Aliyun from "../src/index.ts";
import { inCloud, nodeFunction, type World } from "./world.ts";

const { FC, OSS, RAM } = Aliyun;
const refused = { status: 400, code: "InvalidArgument" };
/** Every role with its policies, and every statement of every policy. */
const permissions = (w: World) => ({
  roles: Object.fromEntries(
    [...w.cloud.ram.roles].map(([name, role]) => [name, [...role.attached].toSorted()]),
  ),
  policies: Object.fromEntries(
    [...w.cloud.ram.policies].map(([name, policy]) => [
      name,
      JSON.parse(policy.versions.find((v) => v.IsDefaultVersion)?.PolicyDocument ?? "").Statement,
    ]),
  ),
});
const roleOf = (w: World) => w.cloud.fc.get("/2023-03-30/functions/app")?.role;
const actionsOf = (w: World) => w.grantsOf("app").flatMap((s) => s.Action);
/** The calls that change RAM or the function, in order. */
const changes = (w: World, since: number) =>
  w.cloud.actions.slice(since).filter((a) => !/^(OSS|Get|List|TagResources)/.test(a));

/** An app whose role and bindings the test changes between deployments. */
const appWith = () => {
  const current = {
    role: undefined as "blue" | "green" | undefined,
    bound: ["read"] as ("read" | "write")[],
    memorySize: 256,
    /** Name the role by its ARN, as for a role that another stack owns. */
    byArn: false,
  };
  const stack = Effect.gen(function* () {
    const bucket = yield* OSS.Bucket("Uploads", { bucketName: "uploads-test" });
    const trustService = "fc.aliyuncs.com";
    const roles = {
      blue: yield* RAM.Role("Blue", { roleName: "blue", trustService }),
      green: yield* RAM.Role("Green", { roleName: "green", trustService }),
    };
    yield* FC.Function(
      "App",
      Effect.gen(function* () {
        if (current.bound.includes("read")) yield* OSS.GetObject(bucket);
        if (current.bound.includes("write")) yield* OSS.PutObject(bucket);
        const role = current.role && roles[current.role];
        const { memorySize } = current;
        return {
          ...nodeFunction,
          functionName: "app",
          memorySize,
          ...(current.byArn ? { role: role?.arn } : { ramRole: role }),
        };
      }).pipe(Effect.provide(OSS.bindings)),
    );
  });
  return { current, stack };
};

describe("a function that cannot be created", () => {
  it(
    "leaves no role and no policy behind",
    inCloud(async (w) => {
      const { stack } = appWith();
      w.cloud.faults.set("CreateFunction", [refused]);
      await expect(w.deploy(stack)).rejects.toThrow(/InvalidArgument/);
      expect(w.cloud.actions).toContain("CreatePolicy");
      expect(permissions(w)).toEqual({ roles: { blue: [], green: [] }, policies: {} });
      await w.deploy(stack);
      expect(actionsOf(w)).toEqual(["oss:GetObject"]);
    }),
  );
  it(
    "leaves a role that is not its own as it was",
    inCloud(async (w) => {
      const { current, stack } = appWith();
      current.role = "blue";
      w.cloud.faults.set("CreateFunction", [refused]);
      await expect(w.deploy(stack)).rejects.toThrow(/InvalidArgument/);
      expect(permissions(w)).toEqual({ roles: { blue: [], green: [] }, policies: {} });
    }),
  );
  it(
    "leaves nothing behind when attaching the policy is what fails",
    inCloud(async (w) => {
      const { stack } = appWith();
      w.cloud.faults.set("AttachPolicyToRole", [{ status: 403, code: "NoPermission" }]);
      await expect(w.deploy(stack)).rejects.toThrow(/NoPermission/);
      expect(permissions(w)).toEqual({ roles: { blue: [], green: [] }, policies: {} });
      expect(w.cloud.actions).not.toContain("CreateFunction");
    }),
  );
  it(
    "reports the failure of the function and not the one of the cleanup",
    inCloud(async (w) => {
      const { stack } = appWith();
      w.cloud.faults.set("CreateFunction", [refused]);
      w.cloud.faults.set("DetachPolicyFromRole", [{ status: 403, code: "NoPermission" }]);
      await expect(w.deploy(stack)).rejects.toThrow(/InvalidArgument/);
      // The next deployment picks up what is left.
      await w.deploy(stack);
      await w.destroy(stack);
      expect(permissions(w)).toEqual({ roles: {}, policies: {} });
    }),
  );
  it(
    "keeps the permissions when the function runs with them after all",
    inCloud(async (w) => {
      const { stack } = appWith();
      // The function exists, and the first look at it fails.
      w.cloud.faults.set("GetFunction", [undefined, refused]);
      await expect(w.deploy(stack)).rejects.toThrow(/GetFunction/);
      expect(w.cloud.fc.size).toBe(1);
      expect(actionsOf(w)).toEqual(["oss:GetObject"]);
    }),
  );
});

describe("a function that moves to another role", () => {
  it.each<["blue" | undefined, "green" | undefined]>([
    ["blue", "green"],
    [undefined, "green"],
    ["blue", undefined],
  ])("from %s to %s gets a policy there before it loses the old one", (from, to) =>
    inCloud(async (w) => {
      const { current, stack } = appWith();
      current.role = from;
      await w.deploy(stack);
      const old = permissions(w);
      const oldRole = roleOf(w);
      const [oldPolicy] = Object.keys(old.policies);

      // The update fails. The old role still has what the running function needs.
      current.role = to;
      current.bound = ["write"];
      w.cloud.faults.set("UpdateFunction", [refused]);
      let since = w.cloud.actions.length;
      await expect(w.deploy(stack)).rejects.toThrow(/InvalidArgument/);
      expect(changes(w, since)).toContain("AttachPolicyToRole");
      expect(roleOf(w)).toBe(oldRole);
      expect(permissions(w)).toEqual(old);
      expect(w.cloud.ram.policies.get(oldPolicy)?.versions).toHaveLength(1);
      expect(actionsOf(w)).toEqual(["oss:GetObject"]);

      // The update works. Only then does the old role lose its policy.
      since = w.cloud.actions.length;
      await w.deploy(stack);
      const done = changes(w, since);
      const cutover = done.indexOf("UpdateFunction");
      expect(done.slice(0, cutover)).toEqual([
        ...(to ? [] : ["CreateRole"]),
        "CreatePolicy",
        "AttachPolicyToRole",
      ]);
      expect(done.slice(cutover + 1)).toEqual([
        "DetachPolicyFromRole",
        "DeletePolicy",
        ...(from ? [] : ["DeleteRole"]),
      ]);
      expect(roleOf(w)).not.toBe(oldRole);
      expect(actionsOf(w)).toEqual(["oss:PutObject"]);
      expect(Object.keys(permissions(w).policies)).toHaveLength(1);
      expect((await w.deploy(stack)).summary).toMatchObject({ update: 0 });
      await w.destroy(stack);
      expect(permissions(w)).toEqual({ roles: {}, policies: {} });
    })(),
  );
  it(
    "waits for Function Compute to know the new role",
    inCloud(async (w) => {
      const { current, stack } = appWith();
      current.role = "blue";
      await w.deploy(stack);
      current.role = "green";
      const pending = { status: 403, code: "AccessDenied" };
      w.cloud.faults.set("UpdateFunction", [pending, pending]);
      await w.deploy(stack);
      expect(w.cloud.actions.filter((a) => a === "UpdateFunction")).toHaveLength(3);
      expect(roleOf(w)).toBe("acs:ram::123456:role/green");
    }),
  );
});

describe("a function that keeps its role", () => {
  it(
    "gets new permissions before it changes, and loses old ones after",
    inCloud(async (w) => {
      const { current, stack } = appWith();
      await w.deploy(stack);
      current.bound = ["write"];
      const since = w.cloud.actions.length;
      await w.deploy(stack);
      const [policy] = w.cloud.ram.policies.values();
      const documents = policy.versions.map((v) =>
        JSON.parse(v.PolicyDocument).Statement.flatMap((s: { Action: string[] }) => s.Action),
      );
      expect(documents).toEqual([
        ["oss:GetObject"],
        ["oss:GetObject", "oss:PutObject"],
        ["oss:PutObject"],
      ]);
      // Attaching the policy again repairs a role that somebody detached it from.
      expect(changes(w, since)).toEqual([
        "CreatePolicyVersion",
        "AttachPolicyToRole",
        "UpdateFunction",
        "CreatePolicyVersion",
        "AttachPolicyToRole",
      ]);
      expect(actionsOf(w)).toEqual(["oss:PutObject"]);
    }),
  );
  it(
    "has its old permissions back when the update is refused",
    inCloud(async (w) => {
      const { current, stack } = appWith();
      await w.deploy(stack);
      const old = permissions(w);
      current.bound = ["read", "write"];
      w.cloud.faults.set("UpdateFunction", [refused]);
      await expect(w.deploy(stack)).rejects.toThrow(/InvalidArgument/);
      expect(permissions(w)).toEqual(old);
      await w.deploy(stack);
      expect(actionsOf(w)).toEqual(["oss:GetObject", "oss:PutObject"]);
    }),
  );
  it(
    "keeps both sets when nobody knows whether the update happened",
    inCloud(async (w) => {
      const { current, stack } = appWith();
      await w.deploy(stack);
      current.bound = ["write"];
      w.cloud.faults.set(
        "UpdateFunction",
        Array.from({ length: 5 }, () => ({ status: 500, code: "InternalServerError" })),
      );
      await expect(w.deploy(stack)).rejects.toThrow(/InternalServerError/);
      expect(actionsOf(w)).toEqual(["oss:GetObject", "oss:PutObject"]);
      await w.deploy(stack);
      expect(actionsOf(w)).toEqual(["oss:PutObject"]);
    }),
  );
});

describe("a function that gets its first binding on a role it already has", () => {
  const lost = Array.from({ length: 5 }, () => ({ status: 500, code: "InternalServerError" }));
  /** A running function with an external role and no bindings. */
  const running = async (w: World, byArn: boolean) => {
    const app = appWith();
    Object.assign(app.current, { role: "blue", bound: [], byArn });
    await w.deploy(app.stack);
    expect(roleOf(w)).toBe("acs:ram::123456:role/blue");
    expect(permissions(w)).toEqual({ roles: { blue: [], green: [] }, policies: {} });
    return app;
  };
  for (const byArn of [false, true])
    it(
      `leaves nothing on a role named by ${byArn ? "ARN" : "resource"} when the update is refused`,
      inCloud(async (w) => {
        const { current, stack } = await running(w, byArn);
        const old = permissions(w);
        current.bound = ["read"];
        w.cloud.faults.set("UpdateFunction", [refused]);
        const since = w.cloud.actions.length;
        await expect(w.deploy(stack)).rejects.toThrow(/InvalidArgument/);
        expect(changes(w, since)).toEqual([
          "CreatePolicy",
          "AttachPolicyToRole",
          "UpdateFunction",
          "DetachPolicyFromRole",
          "DeletePolicy",
        ]);
        expect(permissions(w)).toEqual(old);
        expect(roleOf(w)).toBe("acs:ram::123456:role/blue");

        await w.deploy(stack);
        expect(actionsOf(w)).toEqual(["oss:GetObject"]);
        await w.destroy(stack);
        expect(permissions(w)).toEqual({ roles: {}, policies: {} });
      }),
    );
  it(
    "leaves nothing behind when attaching the policy is what fails",
    inCloud(async (w) => {
      const { current, stack } = await running(w, false);
      const old = permissions(w);
      current.bound = ["read"];
      w.cloud.faults.set("AttachPolicyToRole", [{ status: 403, code: "NoPermission" }]);
      const since = w.cloud.actions.length;
      await expect(w.deploy(stack)).rejects.toThrow(/NoPermission/);
      expect(changes(w, since)).not.toContain("UpdateFunction");
      expect(permissions(w)).toEqual(old);
    }),
  );
  it(
    "keeps the permissions while nobody knows whether the update happened, and goes back to them",
    inCloud(async (w) => {
      const { current, stack } = await running(w, false);
      current.bound = ["read"];
      w.cloud.faults.set("UpdateFunction", [...lost]);
      await expect(w.deploy(stack)).rejects.toThrow(/InternalServerError/);
      expect(actionsOf(w)).toEqual(["oss:GetObject"]);
      const kept = permissions(w);

      // State does not know the policy, and the function may need it.
      current.bound = ["write"];
      w.cloud.faults.set("UpdateFunction", [refused]);
      const since = w.cloud.actions.length;
      await expect(w.deploy(stack)).rejects.toThrow(/InvalidArgument/);
      expect(changes(w, since)).toContain("CreatePolicyVersion");
      expect(permissions(w)).toEqual(kept);

      await w.deploy(stack);
      expect(actionsOf(w)).toEqual(["oss:PutObject"]);
      await w.destroy(stack);
      expect(permissions(w)).toEqual({ roles: {}, policies: {} });
    }),
  );
  it(
    "does not attach a policy again that was there and not attached",
    inCloud(async (w) => {
      const { current, stack } = await running(w, false);
      current.bound = ["read"];
      w.cloud.faults.set("UpdateFunction", [...lost]);
      await expect(w.deploy(stack)).rejects.toThrow(/InternalServerError/);
      w.cloud.ram.roles.get("blue")?.attached.clear();
      const detached = permissions(w);
      expect(Object.keys(detached.policies)).toHaveLength(1);
      w.cloud.faults.set("UpdateFunction", [refused]);
      await expect(w.deploy(stack)).rejects.toThrow(/InvalidArgument/);
      expect(permissions(w)).toEqual(detached);
    }),
  );
});

describe("an update that is refused after an attempt without a clear answer", () => {
  const conflict = { status: 409, code: "ResourceConflict" };
  const broken = { status: 500, code: "InternalServerError" };
  /** Deploy an app, change it, and let the update fail like this. */
  const failUpdate = async (
    w: World,
    faults: World["cloud"]["faults"] extends Map<string, infer F> ? F : never,
    change: Partial<ReturnType<typeof appWith>["current"]>,
    role?: "blue",
  ) => {
    const app = appWith();
    app.current.role = role;
    await w.deploy(app.stack);
    const old = permissions(w);
    Object.assign(app.current, change);
    w.cloud.faults.set("UpdateFunction", [...faults]);
    const since = w.cloud.actions.length;
    const error = await w.deploy(app.stack).then(() => "deployed", String);
    const updates = changes(w, since).filter((a) => a === "UpdateFunction").length;
    return { ...app, old, error, updates };
  };
  it.each<[string, Parameters<typeof failUpdate>[1], RegExp]>([
    ["500, then 409", [broken, conflict], /409, ResourceConflict/],
    ["500 that took effect, then 409", [{ ...broken, applied: true }, conflict], /409/],
    ["500, 429, then 409", [broken, 429, conflict], /409, ResourceConflict/],
    ["a lost connection, then 400", ["disconnect", refused], /400, InvalidArgument/],
    ["503, then 404", [503, { status: 404, code: "FunctionNotFound" }], /404/],
  ])("keeps both sets of permissions after %s", (_, faults, message) =>
    inCloud(async (w) => {
      const { stack, error, updates } = await failUpdate(w, faults, { bound: ["write"] });
      expect(error).toMatch(message);
      expect(error).toMatch(/An earlier attempt got no clear answer/);
      expect(updates).toBe(faults.length);
      expect(actionsOf(w)).toEqual(["oss:GetObject", "oss:PutObject"]);
      // The next deployment settles it.
      await w.deploy(stack);
      expect(actionsOf(w)).toEqual(["oss:PutObject"]);
      await w.destroy(stack);
      expect(permissions(w)).toEqual({ roles: {}, policies: {} });
    })(),
  );
  it(
    "keeps the first policy of a role that the function already has",
    inCloud(async (w) => {
      const { current, stack } = appWith();
      Object.assign(current, { role: "blue", bound: [] });
      await w.deploy(stack);
      current.bound = ["read"];
      w.cloud.faults.set("UpdateFunction", [{ ...broken, applied: true }, conflict]);
      await expect(w.deploy(stack)).rejects.toThrow(/409/);
      expect(actionsOf(w)).toEqual(["oss:GetObject"]);
    }),
  );
  it.each<[string, Parameters<typeof failUpdate>[1], RegExp]>([
    [
      "an answer that cannot be read",
      ["garbled"],
      /UpdateFunction: Malformed Aliyun JSON response/,
    ],
    ["a 408 from a gateway", [{ status: 408, code: "RequestTimeout" }], /408, RequestTimeout/],
  ])("keeps both sets after %s", (_, faults, message) =>
    inCloud(async (w) => {
      const { error } = await failUpdate(w, faults, { bound: ["write"] });
      expect(error).toMatch(message);
      expect(actionsOf(w)).toEqual(["oss:GetObject", "oss:PutObject"]);
    })(),
  );
  it(
    "remembers the attempt while it waits for a role to arrive",
    inCloud(async (w) => {
      const pending = { status: 403, code: "AccessDenied" };
      const faults = [broken, pending, pending, conflict];
      const { error, updates } = await failUpdate(w, faults, { role: "green" }, "blue");
      expect(updates).toBe(4);
      expect(error.match(/An earlier attempt got no clear answer/g)).toHaveLength(1);
      expect(error).toMatch(/409, ResourceConflict/);
    }),
  );
  it.each<[string, Parameters<typeof failUpdate>[1]]>([
    ["409", [conflict]],
    ["429, then 409", [429, conflict]],
  ])("goes back to the old permissions after %s alone", (_, faults) =>
    inCloud(async (w) => {
      const { old, error } = await failUpdate(w, faults, { bound: ["write"] });
      expect(error).toMatch(/409, ResourceConflict\)$/);
      expect(permissions(w)).toEqual(old);
    })(),
  );
  it(
    "does not count a broken answer to another request",
    inCloud(async (w) => {
      const { current, stack } = appWith();
      await w.deploy(stack);
      const old = permissions(w);
      current.bound = ["write"];
      w.cloud.faults.set("GetPolicy", [broken]);
      w.cloud.faults.set("UpdateFunction", [conflict]);
      await expect(w.deploy(stack)).rejects.toThrow(/409/);
      expect(permissions(w)).toEqual(old);
    }),
  );
  it.each<[string, string | null, number]>([
    ["keeps the permissions of the new role while an update is under way", "InProgress", 1],
    ["takes them back once the function has settled on the old role", null, 0],
  ])("%s", (_, lastUpdateStatus, kept) =>
    inCloud(async (w) => {
      const { current, stack } = appWith();
      current.role = "blue";
      await w.deploy(stack);
      Object.assign(w.cloud.fc.get("/2023-03-30/functions/app") ?? {}, { lastUpdateStatus });
      current.role = "green";
      w.cloud.faults.set("UpdateFunction", [broken, conflict]);
      await expect(w.deploy(stack)).rejects.toThrow(/409/);
      const { roles } = permissions(w);
      expect(roles.blue).toHaveLength(1);
      expect(roles.green).toHaveLength(kept);
    })(),
  );
});
