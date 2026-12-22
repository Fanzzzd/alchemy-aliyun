import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import * as Aliyun from "../src/index.ts";
import { failure, halfway, inCloud, lost, nodeFunction, type World } from "./world.ts";

const { FC, OSS, RAM, SLS } = Aliyun;
const project = { projectName: "shop-logs" };
const projectOf = (w: World, name = "shop-logs") => w.cloud.services.projects.get(name);

describe("Project", () => {
  it(
    "is created, changes its description, repairs drift, makes room for a replacement and goes",
    inCloud(async (w) => {
      let props: Aliyun.SLS.ProjectProps = { ...project, description: "first" };
      const stack = Effect.suspend(() => SLS.Project("Logs", props));
      expect((await w.deploy(stack)).outputs).toEqual({
        projectName: "shop-logs",
        region: "cn-hongkong",
        arn: "acs:log:cn-hongkong:123456:project/shop-logs",
        description: "first",
        endpoint: "shop-logs.cn-hongkong.log.aliyuncs.com",
      });
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 1 });
      expect(await w.drifted(stack)).toEqual([]);
      projectOf(w).description = "changed";
      expect(await w.drifted(stack)).toEqual(["Logs"]);
      // The default that is written out is no replacement.
      props = { ...project, dataRedundancyType: "LRS" };
      expect(await w.deploy(stack)).toMatchObject({
        summary: { update: 1, replace: 0 },
        outputs: { description: "" },
      });
      // The name stays, so the old project has to go first.
      props = { ...project, dataRedundancyType: "ZRS" };
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 1 });
      expect(projectOf(w)).toMatchObject({ dataRedundancyType: "ZRS" });
      w.cloud.services.projects.clear();
      await w.destroy(stack);
      expect(w.count("DeleteProject")).toBe(2);
    }),
  );
  /** A project with a logstore and an index in it, all of them under names of your own. */
  const filled = (change: Aliyun.SLS.ProjectProps) =>
    Effect.gen(function* () {
      const { projectName } = yield* SLS.Project("Logs", { ...project, ...change });
      const { logstoreName } = yield* SLS.Logstore("Store", { projectName, logstoreName: "app" });
      return yield* SLS.Index("Index", { projectName, logstoreName, line: {} });
    });
  const here = { region: "cn-hongkong" } as const;
  it.each<[string, Aliyun.SLS.ProjectProps, Aliyun.SLS.ProjectProps]>([
    ["starts to name the region it is in", {}, here],
    ["stops naming the region it is in", here, {}],
    ["says nothing about its region", {}, {}],
  ])("makes room for a replacement that %s, with all that is in it", (_, before, after) =>
    inCloud(async (w) => {
      await w.deploy(filled(before));
      const made = projectOf(w);
      w.cloud.actions.length = 0;
      const next = filled({ ...after, dataRedundancyType: "ZRS" });
      expect((await w.deploy(next)).summary).toMatchObject({ replace: 3 });
      const writes = w.cloud.actions.filter((action) => /^(?:Create|Delete|Update)/.test(action));
      expect(writes.slice(0, 2)).toEqual(["DeleteProject", "CreateProject"]);
      expect(writes.filter((action) => action.startsWith("Update"))).toEqual([]);
      // Nothing that belongs to the old project is deleted from the new one.
      expect(projectOf(w)).not.toBe(made);
      expect(projectOf(w).dataRedundancyType).toBe("ZRS");
      expect([...projectOf(w).logstores.keys()]).toEqual(["app"]);
      expect(projectOf(w).logstores.get("app").index).toBeDefined();
      expect((await w.deploy(next)).summary).toMatchObject({ noop: 3 });
      expect(await w.drifted(next)).toEqual([]);
    })(),
  );
  it(
    "makes room when it is given the name it already has, and none for another region",
    inCloud(async (w) => {
      const { projects } = w.cloud.services;
      await w.deploy(SLS.Project("Logs"));
      const [projectName] = projects.keys();
      const named = { projectName, dataRedundancyType: "ZRS" } as const;
      expect((await w.deploy(SLS.Project("Logs", named))).summary).toMatchObject({ replace: 1 });
      expect([...projects.values()]).toMatchObject([named]);
      const writes = () => w.cloud.actions.filter((action) => /^(?:Create|Delete)/.test(action));
      expect(writes()).toEqual(["CreateProject", "DeleteProject", "CreateProject"]);
      // Without its name the new one is there before the old one goes.
      await w.deploy(SLS.Project("Logs", { dataRedundancyType: "LRS" }));
      expect(writes().slice(3)).toEqual(["CreateProject", "DeleteProject"]);
      expect([...projects.keys()]).not.toContain(projectName);
      expect(projects.size).toBe(1);
    }),
  );
  it(
    "does not take over a project that keeps its logs in another way",
    inCloud(async (w) => {
      const theirs = { ...project, description: "by hand", dataRedundancyType: "LRS" };
      w.cloud.services.sls({
        method: "POST",
        host: "cn-hongkong.log.aliyuncs.com",
        path: "/",
        search: "",
        headers: {},
        body: JSON.stringify(theirs),
      });
      await expect(
        w.adopt(SLS.Project("Logs", { ...project, dataRedundancyType: "ZRS" })),
      ).rejects.toThrow(
        "SLS project shop-logs exists with dataRedundancyType LRS, which cannot change",
      );
      expect(projectOf(w)).toMatchObject(theirs);
      await w.adopt(SLS.Project("Logs", { ...project, dataRedundancyType: "LRS" }));
      expect(projectOf(w).description).toBe("");
    }),
  );
  it(
    "takes over a project only when told to",
    inCloud(async (w) => {
      const request = { method: "POST", path: "/", search: "", headers: {} };
      const host = "cn-hongkong.log.aliyuncs.com";
      const body = JSON.stringify({ ...project, description: "by hand" });
      w.cloud.services.sls({ ...request, host, body });
      const stack = SLS.Project("Logs", project);
      await expect(w.deploy(stack)).rejects.toThrow(/not owned/);
      expect(projectOf(w).description).toBe("by hand");
      await w.adopt(stack);
      expect(projectOf(w).description).toBe("");
    }),
  );
  it(
    "finishes a create that stopped halfway or whose answer got lost",
    inCloud(async (w) => {
      const stack = SLS.Project("Logs", { description: "one" });
      w.cloud.faults.set("CreateProject", [lost]);
      expect(await failure(w, stack)).toContain("InternalError");
      // POST is not repeated, since the first one may have worked.
      expect(w.count("CreateProject")).toBe(1);
      w.cloud.faults.set("GetProject", halfway());
      expect(await failure(w, stack)).toContain("AccessDenied");
      expect((await w.deploy(stack)).outputs).toMatchObject({
        projectName: expect.stringMatching(/^world-logs-[a-z0-9-]+$/),
      });
      expect(w.cloud.services.projects.size).toBe(1);
      expect(w.count("CreateProject")).toBe(1);
    }),
  );
  it(
    "skips the recycle bin for true alone",
    inCloud(async (w) => {
      const queries: string[] = [];
      const { services } = w.cloud;
      const sls = services.sls;
      services.sls = (request) => {
        if (request.method === "DELETE") queries.push(request.search);
        return sls(request);
      };
      for (const forceDelete of [undefined, false, "false", "true", true]) {
        const stack = SLS.Project("Logs", { ...project, forceDelete: forceDelete as boolean });
        await w.deploy(stack);
        await w.destroy(stack);
      }
      expect(queries).toEqual(["", "", "", "", "forceDelete=true"]);
    }),
  );
  it(
    "refuses names that do not fit into a host before it sends anything",
    inCloud(async (w) => {
      for (const projectName of ["ab", "Shop", "-shop", "shop-", "example.com/a", "a".repeat(64)])
        expect(await failure(w, SLS.Project("Bad", { projectName }))).toContain(
          "A project name is",
        );
      expect(w.cloud.hosts).toEqual([]);
    }),
  );
});

describe("Logstore", () => {
  type Change = Partial<Aliyun.SLS.LogstoreProps>;
  const storeWith = (change: Change) =>
    Effect.gen(function* () {
      const { projectName } = yield* SLS.Project("Logs", project);
      return yield* SLS.Logstore("Store", { projectName, logstoreName: "app", ...change });
    });
  const rowOf = (w: World, name = "app") => projectOf(w).logstores.get(name)?.row;
  it(
    "is created, changes in place, is replaced and goes",
    inCloud(async (w) => {
      let change: Change = {};
      const stack = Effect.suspend(() => storeWith(change));
      expect((await w.deploy(stack)).outputs).toEqual({
        projectName: "shop-logs",
        logstoreName: "app",
        region: "cn-hongkong",
        arn: "acs:log:cn-hongkong:123456:project/shop-logs/logstore/app",
        ttl: 30,
        shardCount: 2,
      });
      const defaults = {
        ttl: 30,
        autoSplit: false,
        maxSplitShard: 64,
        mode: "standard",
        enable_tracking: false,
        appendMeta: false,
      };
      expect(rowOf(w)).toMatchObject(defaults);
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 2 });
      expect(await w.drifted(stack)).toEqual([]);
      rowOf(w).ttl = 1;
      expect(await w.drifted(stack)).toEqual(["Store"]);
      change = {
        ttl: 90,
        hotTtl: 30,
        infrequentAccessTtl: 30,
        autoSplit: true,
        maxSplitShard: 8,
        mode: "query",
        enableTracking: true,
        appendMeta: true,
      };
      expect(await w.deploy(stack)).toMatchObject({
        summary: { update: 1 },
        outputs: { ttl: 90 },
      });
      expect(rowOf(w)).toMatchObject({
        ttl: 90,
        hot_ttl: 30,
        infrequentAccessTTL: 30,
        autoSplit: true,
        maxSplitShard: 8,
        mode: "query",
        enable_tracking: true,
        appendMeta: true,
      });
      // Text from an untyped caller turns nothing on.
      const untyped = { autoSplit: "true", enableTracking: "true", appendMeta: "true" };
      change = untyped as unknown as Change;
      await w.deploy(stack);
      expect(rowOf(w)).toMatchObject(defaults);

      change = { logstoreName: "web" };
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 1 });
      expect([...projectOf(w).logstores.keys()]).toEqual(["web"]);
      projectOf(w).logstores.clear();
      await w.destroy(stack);
      expect(w.cloud.services.projects.size).toBe(0);
    }),
  );
  it(
    "keeps its shards, which split on their own",
    inCloud(async (w) => {
      await w.deploy(storeWith({ shardCount: 4, autoSplit: true }));
      rowOf(w).shardCount = 9;
      expect((await w.deploy(storeWith({ shardCount: 4, ttl: 60 }))).outputs).toMatchObject({
        shardCount: 9,
        ttl: 60,
      });
      expect(await failure(w, storeWith({ shardCount: 5 }))).toContain("cannot change shardCount");
      expect(rowOf(w)).toMatchObject({ shardCount: 9, ttl: 60 });
    }),
  );
  it(
    "waits for a new project, and goes with one that is replaced",
    inCloud(async (w) => {
      const { settings, projects } = w.cloud.services;
      settings.hiddenReads = 3;
      let projectName = "first-logs";
      const stack = Effect.suspend(() =>
        Effect.gen(function* () {
          const logs = yield* SLS.Project("Logs", { projectName });
          return yield* SLS.Logstore("Store", {
            projectName: logs.projectName,
            logstoreName: "app",
          });
        }),
      );
      w.cloud.faults.set("CreateLogStore", [{ status: 404, code: "ProjectNotExist" }]);
      await w.deploy(stack);
      expect(w.count("CreateLogStore")).toBe(2);
      projectName = "second-logs";
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 2 });
      expect([...projects.keys()]).toEqual(["second-logs"]);
      expect(projects.get("second-logs").logstores.size).toBe(1);
    }),
  );
  it(
    "finishes a create that stopped halfway, and takes over nothing else",
    inCloud(async (w) => {
      const generated = storeWith({ logstoreName: undefined });
      w.cloud.faults.set("GetLogStore", halfway());
      expect(await failure(w, generated)).toContain("AccessDenied");
      await w.deploy(generated);
      expect([...projectOf(w).logstores.keys()]).toEqual([expect.stringMatching(/^world-store-/)]);
      projectOf(w).logstores.set("app", { row: { logstoreName: "app", ttl: 1, shardCount: 1 } });
      expect(await failure(w, storeWith({}))).toContain("not owned");
      expect(rowOf(w).ttl).toBe(1);
      expect(await failure(w, storeWith({ logstoreName: "a/b" }))).toContain("A logstore name is");
    }),
  );
});

describe("Index", () => {
  type Change = Omit<Aliyun.SLS.IndexProps, "projectName" | "logstoreName">;
  const indexed = (change: Change) =>
    Effect.gen(function* () {
      const { projectName } = yield* SLS.Project("Logs", project);
      const { logstoreName } = yield* SLS.Logstore("Store", { projectName, logstoreName: "app" });
      return yield* SLS.Index("Index", { projectName, logstoreName, ...change });
    });
  const indexOf = (w: World) => projectOf(w).logstores.get("app").index;
  it(
    "is created, changes in place, repairs drift and goes",
    inCloud(async (w) => {
      let change: Change = { line: {} };
      const stack = Effect.suspend(() => indexed(change));
      const first = (await w.deploy(stack)).outputs;
      expect(first).toEqual({
        projectName: "shop-logs",
        logstoreName: "app",
        region: "cn-hongkong",
        indexedKeys: [],
        fullText: true,
      });
      expect(indexOf(w)).toEqual({
        line: { token: [...SLS.DEFAULT_TOKENS], caseSensitive: false, chn: false },
        max_text_len: 2048,
      });
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 3 });
      expect(await w.drifted(stack)).toEqual([]);

      change = {
        line: { token: [" "], caseSensitive: true, chinese: true, excludeKeys: ["password"] },
        keys: {
          status: { type: "long", alias: "code" },
          message: { type: "text", chinese: true, docValue: false },
          detail: { type: "json" },
        },
        maxTextLen: 64,
      };
      expect(await w.deploy(stack)).toMatchObject({
        summary: { update: 1 },
        outputs: { indexedKeys: ["detail", "message", "status"], fullText: true },
      });
      const words = { token: [...SLS.DEFAULT_TOKENS], caseSensitive: false };
      expect(indexOf(w)).toEqual({
        line: { token: [" "], caseSensitive: true, chn: true, exclude_keys: ["password"] },
        keys: {
          status: { type: "long", alias: "code", doc_value: true },
          message: { type: "text", ...words, chn: true, alias: "", doc_value: false },
          detail: { type: "json", ...words, chn: false, alias: "", doc_value: true },
        },
        max_text_len: 64,
      });
      delete indexOf(w).keys.status;
      expect(await w.drifted(stack)).toEqual(["Index"]);

      const without = Effect.gen(function* () {
        const { projectName } = yield* SLS.Project("Logs", project);
        yield* SLS.Logstore("Store", { projectName, logstoreName: "app" });
      });
      await w.deploy(without);
      expect(indexOf(w)).toBeUndefined();
      // Nothing is left to delete.
      await w.deploy(stack);
      delete projectOf(w).logstores.get("app").index;
      await w.deploy(without);
      expect(w.count("DeleteIndex")).toBe(2);
    }),
  );
  it(
    "waits for a new logstore, and finishes a create that stopped halfway",
    inCloud(async (w) => {
      w.cloud.faults.set("CreateIndex", [{ status: 404, code: "LogStoreNotExist" }]);
      // The engine looks for an index of somebody else, and the create for its own.
      w.cloud.faults.set("GetIndex", [undefined, ...halfway()]);
      const stack = indexed({ line: { includeKeys: ["message"] } });
      expect(await failure(w, stack)).toContain("AccessDenied");
      expect(w.count("CreateIndex")).toBe(2);
      // An index has no name of its own that would tell whose it is.
      expect(await failure(w, stack)).toContain("not owned");
      await w.adopt(stack);
      expect(indexOf(w).line.include_keys).toEqual(["message"]);
      expect(w.count("CreateIndex")).toBe(2);
    }),
  );
  it(
    "refuses an index of nothing, and one that includes and excludes",
    inCloud(async (w) => {
      expect(await failure(w, indexed({}))).toContain("An index needs a line, keys or both");
      const line = { includeKeys: ["a"], excludeKeys: ["b"] };
      expect(await failure(w, indexed({ line }))).toContain(
        "Set either includeKeys or excludeKeys",
      );
      expect(w.count("CreateIndex")).toBe(0);
    }),
  );
});

describe("the log of a function", () => {
  const logArn = "acs:log:cn-hongkong:123456:project/shop-logs/logstore/app";
  const writes = { Effect: "Allow", Action: ["log:PostLogStoreLogs"], Resource: [logArn] };
  /** A function that writes its output to a logstore of the same stack. */
  const logging = (
    role?: "own",
    bind: Effect.Effect<unknown, never, Aliyun.OSS.GetObject> = Effect.void,
  ) =>
    Effect.gen(function* () {
      const logs = yield* SLS.Project("Logs", project);
      const store = yield* SLS.Logstore("Store", {
        projectName: logs.projectName,
        logstoreName: "app",
      });
      const ramRole = role && (yield* RAM.Role("Role", { trustService: "fc.aliyuncs.com" }));
      return yield* FC.Function(
        "App",
        Effect.gen(function* () {
          yield* bind;
          return {
            ...nodeFunction,
            functionName: "app",
            logConfig: { project: store.projectName, logstore: store.logstoreName },
            ...(ramRole ? { ramRole } : {}),
          };
        }).pipe(Effect.provide(OSS.bindings)),
      );
    });
  const read = Effect.asVoid(OSS.GetObject({ bucketName: "files" }));
  it(
    "gets a role that may write to that logstore alone, and which goes with the function",
    inCloud(async (w) => {
      await w.deploy(logging());
      expect(w.cloud.fc.get("/2023-03-30/functions/app")).toMatchObject({
        logConfig: { project: "shop-logs", logstore: "app" },
      });
      expect(w.grantsOf("app")).toEqual([writes]);
      const other = { projectName: "shop-logs", logstoreName: "other" };
      projectOf(w).logstores.set("other", { row: { logstoreName: "other" }, logs: [] });
      const put = (store: Aliyun.SLS.LogstoreRef) =>
        Effect.flatMap(SLS.PutLogs(store), (send) => send({ logs: [{ contents: { a: "1" } }] }));
      expect(
        await w.permittedIn("app", {
          own: put({ ...project, logstoreName: "app" }),
          other: put(other),
        }),
      ).toEqual(["own"]);
      expect((await w.deploy(logging())).summary).toMatchObject({ update: 0 });
      await w.destroy(logging());
      expect([w.cloud.ram.roles.size, w.cloud.ram.policies.size]).toEqual([0, 0]);
    }),
  );
  it(
    "adds the permission to those of bindings, on a declared role as well",
    inCloud(async (w) => {
      const reads = {
        Effect: "Allow",
        Action: ["oss:GetObject"],
        Resource: ["acs:oss:*:*:files/*"],
      };
      await w.deploy(logging("own", read));
      expect(w.grantsOf("app")).toEqual([writes, reads]);
      // A role without bindings is as whoever declared it wanted it.
      await w.deploy(logging("own"));
      expect(w.grantsOf("app")).toEqual([]);
      await w.deploy(logging(undefined, read));
      expect(w.grantsOf("app")).toEqual([writes, reads]);
    }),
  );
  it(
    "needs no role when it is turned off",
    inCloud(async (w) => {
      const logConfig = { project: "", logstore: "" };
      await w.deploy(FC.Function("App", { ...nodeFunction, functionName: "app", logConfig }));
      expect(w.cloud.ram.roles.size).toBe(0);
    }),
  );
});
