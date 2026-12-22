import { describe, expect, it } from "vitest";
import { Effect, Layer } from "effect";
import * as Aliyun from "../src/index.ts";
import { inCloud, nodeFunction, type World } from "./world.ts";

const { FC, OSS, RAM } = Aliyun;
const refused = { status: 400, code: "InvalidArgument" };
const conflict = { status: 409, code: "ResourceConflict" };
const broken = { status: 500, code: "InternalServerError" };
/** A server error at every attempt. */
const lost = Array.from({ length: 5 }, () => broken);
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
const rowOf = (w: World) => w.cloud.fc.get("/2023-03-30/functions/app") ?? {};
const roleOf = (w: World) => rowOf(w).role;
const actionsOf = (w: World) => w.grantsOf("app").flatMap((s) => s.Action);
/** The calls that change RAM or the function, in order. */
const changes = (w: World, since: number) =>
  w.cloud.actions.slice(since).filter((a) => !/^(OSS|Get|List|TagResources)/.test(a));

/** An app whose role and bindings the test changes between deployments. */
const appWith = () => {
  const current = {
    role: undefined as "blue" | "green" | undefined,
    bound: ["read"] as ("read" | "write")[],
    /** Other functions the app invokes. */
    invokes: [] as string[],
    memorySize: 256,
    functionName: "app" as string | undefined,
    /** Name the role by its ARN, as for a role that another stack owns. */
    byArn: false,
    /** Whether the function is in the stack. The bucket and the roles always are. */
    present: true,
  };
  const stack = Effect.gen(function* () {
    const bucket = yield* OSS.Bucket("Uploads", { bucketName: "uploads-test" });
    const trustService = "fc.aliyuncs.com";
    const roles = {
      blue: yield* RAM.Role("Blue", { roleName: "blue", trustService }),
      green: yield* RAM.Role("Green", { roleName: "green", trustService }),
    };
    if (!current.present) return;
    yield* FC.Function(
      "App",
      Effect.gen(function* () {
        if (current.bound.includes("read")) yield* OSS.GetObject(bucket);
        if (current.bound.includes("write")) yield* OSS.PutObject(bucket);
        for (const functionName of current.invokes) yield* FC.InvokeFunction({ functionName });
        const role = current.role && roles[current.role];
        const { functionName, memorySize } = current;
        return {
          ...nodeFunction,
          functionName,
          memorySize,
          ...(current.byArn ? { role: role?.arn } : { ramRole: role }),
        };
      }).pipe(Effect.provide(Layer.mergeAll(OSS.bindings, FC.bindings))),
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
      expect(changes(w, since)).toEqual([
        "CreatePolicy",
        "AttachPolicyToRole",
        "UpdateFunction",
        "DetachPolicyFromRole",
        "DeletePolicy",
      ]);
      expect(actionsOf(w)).toEqual(["oss:PutObject"]);
      expect(w.cloud.ram.policies.size).toBe(1);
    }),
  );
  it(
    "keeps its policy when its permissions stay the same",
    inCloud(async (w) => {
      const { current, stack } = appWith();
      await w.deploy(stack);
      const old = permissions(w);
      // Attaching the policy again repairs a role that somebody detached it from.
      for (const role of w.cloud.ram.roles.values()) role.attached.clear();
      current.memorySize = 512;
      const since = w.cloud.actions.length;
      await w.deploy(stack);
      expect(changes(w, since)).toEqual(["AttachPolicyToRole", "UpdateFunction"]);
      expect(permissions(w)).toEqual(old);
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
      w.cloud.faults.set("UpdateFunction", [...lost]);
      await expect(w.deploy(stack)).rejects.toThrow(/InternalServerError/);
      expect(actionsOf(w)).toEqual(["oss:GetObject", "oss:PutObject"]);
      await w.deploy(stack);
      expect(actionsOf(w)).toEqual(["oss:PutObject"]);
    }),
  );
  it.each<["deployment" | "destroy"]>([["deployment"], ["destroy"]])(
    "keeps every set of permissions it may run with until the next %s that works",
    (end) =>
      inCloud(async (w) => {
        const { current, stack } = appWith();
        await w.deploy(stack);
        const attempts: (typeof current.bound)[] = [["write"], ["read", "write"]];
        for (const bound of attempts) {
          current.bound = bound;
          w.cloud.faults.set("UpdateFunction", [broken, conflict]);
          await expect(w.deploy(stack)).rejects.toThrow(/409/);
        }
        expect(w.cloud.ram.policies.size).toBe(3);
        // A refusal takes back only what its own deployment staged.
        const kept = permissions(w);
        Object.assign(current, { bound: ["read"], invokes: ["other"] });
        w.cloud.faults.set("UpdateFunction", [refused]);
        await expect(w.deploy(stack)).rejects.toThrow(/InvalidArgument/);
        expect(permissions(w)).toEqual(kept);

        if (end === "deployment") {
          await w.deploy(stack);
          expect(actionsOf(w).toSorted()).toEqual(["fc:InvokeFunction", "oss:GetObject"]);
          expect(w.cloud.ram.policies.size).toBe(1);
        }
        await w.destroy(stack);
        expect(permissions(w)).toEqual({ roles: {}, policies: {} });
      })(),
  );
});

describe("two sets of permissions that do not fit into one RAM policy", () => {
  /** Permissions on this many functions, in a policy of about 4,000 bytes. */
  const invokes = (version: string) =>
    Array.from({ length: 28 }, (_, i) => version.padEnd(100, "-") + String(i).padStart(2, "0"));
  /** An app with the old set, about to get the new one. */
  const between = async (w: World, role?: "blue") => {
    const app = appWith();
    Object.assign(app.current, { role, bound: [], invokes: invokes("old") });
    await w.deploy(app.stack);
    const old = permissions(w);
    Object.assign(app.current, { invokes: invokes("new") });
    return { ...app, old };
  };
  const bytesOf = (statements: unknown) =>
    Buffer.byteLength(JSON.stringify({ Version: "1", Statement: statements }));
  /** The versions of the functions the app may invoke now. */
  const mayInvoke = (w: World) => [
    ...new Set(
      w
        .grantsOf("app")
        .flatMap((s) => s.Resource)
        .map((resource) => /functions\/(old|new)-/.exec(resource)?.[1]),
    ),
  ];
  for (const role of [undefined, "blue"] as const) {
    const on = role ? "a role of the stack" : "its own role";
    it(
      `are both there on ${on} while nobody knows whether the update happened`,
      inCloud(async (w) => {
        const { stack, old } = await between(w, role);
        w.cloud.faults.set("UpdateFunction", [broken, conflict]);
        const since = w.cloud.actions.length;
        await expect(w.deploy(stack)).rejects.toThrow(/409/);
        // The old policy is the one from before, down to its version.
        expect(changes(w, since)).toEqual([
          "CreatePolicy",
          "AttachPolicyToRole",
          "UpdateFunction",
          "UpdateFunction",
        ]);
        const { policies } = permissions(w);
        expect(policies).toMatchObject(old.policies);
        for (const policy of w.cloud.ram.policies.values()) expect(policy.versions).toHaveLength(1);
        const sizes = Object.values(policies).map(bytesOf);
        expect(sizes).toHaveLength(2);
        expect(Math.max(...sizes)).toBeLessThan(6144);
        expect(bytesOf(Object.values(policies).flat())).toBeGreaterThan(6144);
        expect(mayInvoke(w)).toEqual(["old", "new"]);

        await w.deploy(stack);
        expect(mayInvoke(w)).toEqual(["new"]);
        expect(w.cloud.ram.policies.size).toBe(1);
        await w.destroy(stack);
        expect(permissions(w)).toEqual({ roles: {}, policies: {} });
      }),
    );
    it(
      `leave the old one alone on ${on} when the update is refused`,
      inCloud(async (w) => {
        const { stack, old } = await between(w, role);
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
        expect(mayInvoke(w)).toEqual(["old"]);
      }),
    );
    it(
      `change places on ${on} after the update`,
      inCloud(async (w) => {
        const { stack } = await between(w, role);
        const since = w.cloud.actions.length;
        await w.deploy(stack);
        expect(changes(w, since)).toEqual([
          "CreatePolicy",
          "AttachPolicyToRole",
          "UpdateFunction",
          "DetachPolicyFromRole",
          "DeletePolicy",
        ]);
        expect(mayInvoke(w)).toEqual(["new"]);
      }),
    );
  }
  it(
    "fail before anything changes when one set alone is too large",
    inCloud(async (w) => {
      const { current, stack } = appWith();
      current.invokes = [...invokes("old"), ...invokes("new")];
      await expect(w.deploy(stack)).rejects.toThrow(/RAM allows 6144/);
      expect(permissions(w)).toEqual({ roles: { blue: [], green: [] }, policies: {} });
      expect(w.cloud.actions.filter((a) => a === "CreateRole")).toHaveLength(2);
      expect(w.cloud.actions).not.toContain("CreateFunction");
    }),
  );
});

describe("a function that gets its first binding on a role it already has", () => {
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
      expect(changes(w, since)).toContain("DeletePolicy");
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

describe("a function that is destroyed while state knows no permissions", () => {
  const gone = { roles: {}, policies: {} };
  /** Add policies that are not the app's. */
  const addPolicies = (w: World, names: string[]) => {
    const version = { VersionId: "v1", IsDefaultVersion: true, PolicyDocument: "{}" };
    for (const name of names)
      w.cloud.ram.policies.set(name, { Description: "", versions: [version], published: 1 });
  };
  /** A running function without bindings, whose first binding ended without a clear answer. */
  const unclear = async (w: World, change: Partial<ReturnType<typeof appWith>["current"]> = {}) => {
    const app = appWith();
    Object.assign(app.current, { bound: [], ...change });
    await w.deploy(app.stack);
    app.current.bound = ["read"];
    w.cloud.faults.set("UpdateFunction", [{ ...broken, applied: true }, conflict]);
    await expect(w.deploy(app.stack)).rejects.toThrow(/409/);
    expect(w.cloud.ram.policies.size).toBe(1);
    expect(actionsOf(w)).toEqual(["oss:GetObject"]);
    return app;
  };
  it.each<[string, Parameters<typeof unclear>[1], number]>([
    ["the role that Alchemy created", {}, 3],
    ["a role of the stack", { role: "blue" }, 2],
    ["a role named by its ARN", { role: "blue", byArn: true }, 2],
  ])("takes the staged policy off %s", (_, change, roles) =>
    inCloud(async (w) => {
      const { stack } = await unclear(w, change);
      expect(w.cloud.ram.roles.size).toBe(roles);
      await w.destroy(stack);
      expect(w.cloud.fc.size).toBe(0);
      expect(permissions(w)).toEqual(gone);
    })(),
  );
  it(
    "looks at the role the function has, when the props name another one",
    inCloud(async (w) => {
      const { current, stack } = await unclear(w, { role: "blue" });
      Object.assign(current, { role: "green", bound: [] });
      w.cloud.faults.set("UpdateFunction", [refused]);
      await expect(w.deploy(stack)).rejects.toThrow(/InvalidArgument/);
      expect(roleOf(w)).toBe("acs:ram::123456:role/blue");
      expect(permissions(w).roles.blue).toHaveLength(1);
      await w.destroy(stack);
      expect(permissions(w)).toEqual(gone);
    }),
  );
  it(
    "leaves every other policy on the role alone",
    inCloud(async (w) => {
      const { current, stack } = await unclear(w, { role: "blue" });
      // The policies of other functions differ only in the end of their names.
      const [own] = w.cloud.ram.policies.keys();
      const [, base] = /^(.+)-\w{8}-\w{8}$/.exec(own) ?? [];
      const others = [base.slice(0, -1), base.slice(0, -1) + "0-12345678-12345678", "shared"];
      addPolicies(w, others);
      const attached = [...others.map((name) => "Custom:" + name), "System:AliyunLogFullAccess"];
      for (const policy of attached) w.cloud.ram.roles.get("blue")?.attached.add(policy);
      current.present = false;
      await w.deploy(stack);
      expect(w.cloud.fc.size).toBe(0);
      expect([...w.cloud.ram.policies.keys()]).toEqual(others);
      expect([...(w.cloud.ram.roles.get("blue")?.attached ?? [])]).toEqual(attached);
    }),
  );
  it.each<["blue" | undefined, number]>([
    [undefined, 1],
    ["blue", 1],
    ["blue", 1000],
  ])("finds a policy again that it could detach and not delete, on role %s", (role, page) =>
    inCloud(async (w) => {
      const { stack } = await unclear(w, { role });
      w.cloud.ram.limits.page = page;
      // The policies of the account fill more than one page.
      const others = ["another", "one-more"];
      const [[own, policy]] = w.cloud.ram.policies;
      w.cloud.ram.policies.delete(own);
      addPolicies(w, others);
      w.cloud.ram.policies.set(own, policy);

      w.cloud.faults.set("DeletePolicy", [broken]);
      await expect(w.destroy(stack)).rejects.toThrow(/DeletePolicy failed \(500/);
      expect(w.cloud.fc.size).toBe(0);
      // It is on no role any more, and state never knew it.
      expect([...w.cloud.ram.policies.keys()]).toContain(own);
      expect([...w.cloud.ram.roles.values()].flatMap((r) => [...r.attached])).toEqual([]);

      const since = w.cloud.actions.length;
      await w.destroy(stack);
      expect(w.cloud.ram.roles.size).toBe(0);
      expect([...w.cloud.ram.policies.keys()]).toEqual(others);
      const pages = w.cloud.actions.slice(since).filter((a) => a === "ListPolicies");
      expect(pages).toHaveLength(page === 1 ? 3 : 1);
    })(),
  );
  it(
    "finds a policy on a role that nothing names any more",
    inCloud(async (w) => {
      const { current, stack } = appWith();
      current.role = "blue";
      await w.deploy(stack);
      // A move to green ends without a clear answer, and the app goes back to blue.
      current.role = "green";
      w.cloud.faults.set("UpdateFunction", [broken, conflict]);
      Object.assign(rowOf(w), { lastUpdateStatus: "InProgress" });
      await expect(w.deploy(stack)).rejects.toThrow(/409/);
      Object.assign(rowOf(w), { lastUpdateStatus: "Successful" });
      current.role = "blue";
      await w.deploy(stack);
      expect(permissions(w).roles.green).toHaveLength(1);

      current.present = false;
      await w.deploy(stack);
      expect(permissions(w)).toEqual({ roles: { blue: [], green: [] }, policies: {} });
    }),
  );
  it(
    "needs no access to RAM when there is nothing",
    inCloud(async (w) => {
      const { current, stack } = appWith();
      Object.assign(current, { bound: [], role: "blue" });
      await w.deploy(stack);
      const denied = { status: 403, code: "NoPermission" };
      w.cloud.faults.set("ListPoliciesForRole", [denied, denied]);
      w.cloud.faults.set("ListPolicies", [denied]);
      await w.destroy(stack);
      expect(w.cloud.faults.get("ListPoliciesForRole")).toEqual([]);
      expect(w.cloud.faults.get("ListPolicies")).toEqual([]);
      expect(w.cloud.fc.size).toBe(0);
      expect(permissions(w)).toEqual(gone);
    }),
  );
  it.each<[string, "ListPoliciesForRole" | "DetachPolicyFromRole", boolean]>([
    ["RAM does not answer", "ListPoliciesForRole", false],
    ["it may not take away what it found", "DetachPolicyFromRole", true],
  ])("fails when %s, and finishes the next time", (_, action, refuse) =>
    inCloud(async (w) => {
      const { stack } = await unclear(w);
      w.cloud.faults.set(action, refuse ? [{ status: 403, code: "NoPermission" }] : [...lost]);
      await expect(w.destroy(stack)).rejects.toThrow(action);
      expect(w.cloud.ram.policies.size).toBe(1);
      await w.destroy(stack);
      expect(permissions(w)).toEqual(gone);
    })(),
  );
  it.each(["ListPoliciesForRole", "ListPolicies"])(
    "fails without the permission %s when state knows of a policy",
    (action) =>
      inCloud(async (w) => {
        const { stack } = appWith();
        await w.deploy(stack);
        w.cloud.faults.set(action, [{ status: 403, code: "NoPermission" }]);
        await expect(w.destroy(stack)).rejects.toThrow(action + " failed (403");
        await w.destroy(stack);
        expect(permissions(w)).toEqual(gone);
      })(),
  );
});

describe("an update that is refused after an attempt without a clear answer", () => {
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
});

describe("a move to another role that nobody knows the end of", () => {
  const blue = "acs:ram::123456:role/blue";
  /** Move an app from blue to another role, with an unclear failure and this answer about the function. */
  const move = async (
    w: World,
    answer: { row?: Record<string, unknown>; faults?: typeof lost },
    to: "green" | "a role of its own" = "green",
  ) => {
    const app = appWith();
    app.current.role = "blue";
    await w.deploy(app.stack);
    const old = permissions(w);
    Object.assign(rowOf(w), answer.row);
    Object.assign(app.current, { role: to === "green" ? to : undefined, bound: ["write"] });
    w.cloud.faults.set("UpdateFunction", [broken, conflict]);
    w.cloud.faults.set("GetFunction", [...(answer.faults ?? [])]);
    const since = w.cloud.actions.length;
    await expect(w.deploy(app.stack)).rejects.toThrow(/UpdateFunction failed \(409/);
    return { ...app, old, done: w.cloud.actions.slice(since) };
  };
  it.each<[string, Parameters<typeof move>[1], number?]>([
    ["finds no function", { faults: [{ status: 404, code: "FunctionNotFound" }] }],
    ["is refused", { faults: [{ status: 403, code: "AccessDenied" }] }],
    ["gets no answer", { faults: lost }, 5],
    ["gets no role", { row: { role: undefined } }],
    ["gets an empty role", { row: { role: "" } }],
    ["gets no state", { row: { state: undefined } }],
    ["gets a state it does not know", { row: { state: "Deactivating" } }],
    ["finds a function that is not ready", { row: { state: "Pending" } }],
    ["gets no update status", { row: { lastUpdateStatus: undefined } }],
    ["finds an update under way", { row: { lastUpdateStatus: "InProgress" } }],
    ["finds the new role", { row: { role: "acs:ram::123456:role/green" } }],
    ["finds a third role", { row: { role: "acs:ram::123456:role/red" } }],
  ])("keeps the new permissions when GetFunction %s", (_, answer, reads = 1) =>
    inCloud(async (w) => {
      const { stack, old, done } = await move(w, answer);
      expect(done.filter((a) => a === "GetFunction")).toHaveLength(reads);
      expect(done).not.toContain("DetachPolicyFromRole");
      expect(done).not.toContain("DeletePolicy");
      const { roles, policies } = permissions(w);
      expect(roles.blue).toEqual(old.roles.blue);
      expect(roles.green).toHaveLength(1);
      const [staged] = roles.green;
      expect(policies[staged.replace("Custom:", "")]).toMatchObject([
        { Action: ["oss:PutObject"] },
      ]);

      // The next deployment settles it, and nothing is left at the end.
      Object.assign(rowOf(w), { state: "Active", lastUpdateStatus: "Successful" });
      await w.deploy(stack);
      expect(permissions(w).roles).toMatchObject({ blue: [], green: [staged] });
      await w.destroy(stack);
      expect(permissions(w)).toEqual({ roles: {}, policies: {} });
    })(),
  );
  it.each<[string, Record<string, unknown>]>([
    ["is ready", {}],
    ["failed its last update", { lastUpdateStatus: "Failed" }],
    ["sleeps", { state: "Inactive" }],
    ["reports the role in other letters", { role: blue.toUpperCase() }],
  ])("takes them back when the function surely has the old role and %s", (_, row) =>
    inCloud(async (w) => {
      const { old } = await move(w, { row });
      expect(permissions(w)).toEqual(old);
    })(),
  );
  it(
    "takes a role back that it created",
    inCloud(async (w) => {
      const { old, done } = await move(w, {}, "a role of its own");
      expect(done).toContain("CreateRole");
      expect(permissions(w)).toEqual(old);
    }),
  );
  it.each<["green" | "a role of its own"]>([["green"], ["a role of its own"]])(
    "leaves nothing behind when the stack is destroyed right after a move to %s",
    (to) =>
      inCloud(async (w) => {
        const { stack } = await move(w, { row: { role: undefined } }, to);
        expect(w.cloud.ram.policies.size).toBe(2);
        expect(w.cloud.ram.roles.size).toBe(to === "green" ? 2 : 3);
        await w.destroy(stack);
        expect(permissions(w)).toEqual({ roles: {}, policies: {} });
      })(),
  );
  it(
    "keeps the permissions of a function that it could not see being created",
    inCloud(async (w) => {
      const { current, stack } = appWith();
      current.functionName = undefined;
      w.cloud.faults.set("CreateFunction", ["garbled"]);
      await expect(w.deploy(stack)).rejects.toThrow(/Malformed/);
      expect(w.cloud.fc.size).toBe(1);
      const kept = permissions(w);
      expect(Object.values(kept.policies)).toMatchObject([[{ Action: ["oss:GetObject"] }]]);

      // The next deployment finds the function. A refusal leaves alone what it runs with.
      current.bound = ["write"];
      w.cloud.faults.set("UpdateFunction", [refused]);
      await expect(w.deploy(stack)).rejects.toThrow(/InvalidArgument/);
      expect(permissions(w)).toEqual(kept);
      await w.deploy(stack);
      expect(Object.values(permissions(w).policies)).toMatchObject([
        [{ Action: ["oss:PutObject"] }],
      ]);
      await w.destroy(stack);
      expect(permissions(w)).toEqual({ roles: {}, policies: {} });
    }),
  );
});
