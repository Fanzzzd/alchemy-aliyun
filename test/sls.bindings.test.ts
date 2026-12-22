import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import * as Aliyun from "../src/index.ts";
import { inCloud, nodeFunction, type Bindings, type World } from "./world.ts";

const { FC, SLS } = Aliyun;
type Attempt = Effect.Effect<unknown, unknown, Bindings>;
const app = { projectName: "shop-logs", logstoreName: "app" };
const hour = { from: new Date("2026-01-01T00:00:00Z"), to: new Date("2026-01-01T01:00:00Z") };
const at = (minute: number) => new Date(hour.from.getTime() + minute * 60_000);

const logs = Effect.gen(function* () {
  const { projectName } = yield* SLS.Project("Logs", { projectName: "shop-logs" });
  const store = yield* SLS.Logstore("Store", { projectName, logstoreName: "app" });
  const { logstoreName } = store;
  yield* SLS.Index("Index", { projectName, logstoreName, line: {} });
  // Its name starts like that of the other one.
  yield* SLS.Logstore("Other", { projectName, logstoreName: "app-other" });
  return store;
});
/** Every operation on one logstore. */
const attemptsOn = (store: Aliyun.SLS.LogstoreRef): Record<string, Attempt> => ({
  GetLogs: Effect.flatMap(SLS.GetLogs(store), (get) => get(hour)),
  PutLogs: Effect.flatMap(SLS.PutLogs(store), (put) => put({ logs: [{ contents: { a: "1" } }] })),
});
/** A binding allows its own operation, on its own logstore, until a policy refuses it. */
const deployed = (
  name: "GetLogs" | "PutLogs",
  bind: (store: Aliyun.SLS.Logstore) => Effect.Effect<unknown, never, Bindings>,
) =>
  inCloud(async (w) => {
    await w.deploy(
      Effect.gen(function* () {
        const store = yield* logs;
        yield* FC.Function(
          "App",
          Effect.gen(function* () {
            yield* bind(store);
            return { ...nodeFunction, functionName: "app" };
          }).pipe(Effect.provide(SLS.bindings)) as never,
        );
      }),
    );
    const action = name === "GetLogs" ? "log:GetLogStoreLogs" : "log:PostLogStoreLogs";
    expect(w.grantsOf("app")).toEqual([
      {
        Effect: "Allow",
        Action: [action],
        Resource: ["acs:log:cn-hongkong:123456:project/shop-logs/logstore/app"],
      },
    ]);
    expect(await w.permittedIn("app", attemptsOn(app))).toEqual([name]);
    const other = { ...app, logstoreName: "app-other" };
    expect(await w.permittedIn("app", attemptsOn(other))).toEqual([]);
    w.refuseTo("app", action);
    expect(await w.permittedIn("app", attemptsOn(app))).toEqual([]);
  });
/** Run with the account's own key against a logstore that has an index. */
const asAccount = <A>(
  program: Effect.Effect<A, unknown, Bindings>,
  check: (result: A, w: World) => void | Promise<void>,
  prepare: (w: World) => void = () => {},
) =>
  inCloud(async (w) => {
    await w.deploy(logs);
    prepare(w);
    await check(await w.runWith(w.accountEnvironment, program), w);
  });
const stored = (w: World) =>
  w.cloud.services.projects.get("shop-logs").logstores.get("app").logs as Record<string, string>[];

describe("PutLogs", () => {
  it(
    "may write to its logstore and nothing else",
    deployed("PutLogs", (store) => SLS.PutLogs(store)),
  );
  it(
    "writes every character, with the time, topic, source and tags",
    asAccount(
      Effect.gen(function* () {
        const put = yield* SLS.PutLogs(app);
        const text = '<a href="x">&amp;</a>\r\n\0 鑰匙 🔑';
        yield* put({
          logs: [
            { time: at(1), contents: { level: "info", text, empty: "" } },
            { time: new Date(at(2).getTime() + 999), contents: { level: "error" } },
          ],
          topic: "checkout",
          source: "10.0.0.1",
          tags: { pod: "a b" },
        });
        return text;
      }),
      (text, w) => {
        const rest = {
          __topic__: "checkout",
          __source__: "10.0.0.1",
          "__tag__:pod": "a b",
        };
        expect(stored(w)).toEqual([
          { ...rest, __time__: "1767225660", level: "info", text, empty: "" },
          { ...rest, __time__: "1767225720", level: "error" },
        ]);
      },
    ),
  );
  it(
    "takes the time of the request when a log has none, and packs a lot of logs",
    asAccount(
      Effect.gen(function* () {
        const put = yield* SLS.PutLogs(app);
        const contents = { message: "the same line again ".repeat(50) };
        yield* put({ logs: Array.from({ length: 4096 }, () => ({ contents })) });
        return Math.floor(Date.now() / 1000);
      }),
      (now, w) => {
        const rows = stored(w);
        expect(rows).toHaveLength(4096);
        expect(rows[4095]).toMatchObject({ __topic__: "", __source__: "" });
        expect(rows[4095].message).toHaveLength(1000);
        expect(now - Number(rows[0].__time__)).toBeLessThan(10);
      },
    ),
  );
  it(
    "refuses what Log Service does not take before it sends anything",
    asAccount(
      Effect.gen(function* () {
        const put = yield* SLS.PutLogs(app);
        const wrong = yield* SLS.PutLogs({ ...app, projectName: "example.com/a" });
        const one = { contents: { a: "1" } };
        const errors = yield* Effect.forEach(
          [
            put({ logs: [] }),
            put({ logs: [one, { contents: {} }] }),
            put({ logs: [{ ...one, time: new Date(Number.NaN) }] }),
            put({ logs: [{ ...one, time: new Date(-1) }] }),
            put({ logs: [{ contents: { a: "x".repeat(10 * 1024 * 1024) } }] }),
            wrong({ logs: [one] }),
          ],
          Effect.flip,
        );
        return errors;
      }),
      (errors, w) => {
        for (const error of errors) expect(error).toBeInstanceOf(Aliyun.AliyunValidationError);
        expect(w.count("PutLogs")).toBe(0);
      },
    ),
  );
  it(
    "is not repeated when nobody knows whether the logs arrived",
    asAccount(
      Effect.gen(function* () {
        const put = yield* SLS.PutLogs(app);
        return yield* Effect.flip(put({ logs: [{ contents: { a: "1" } }] }));
      }),
      (error, w) => {
        expect(error).toMatchObject({ code: "TransportError", uncertain: true });
        expect(w.count("PutLogs")).toBe(1);
      },
      (w) => {
        w.cloud.faults.set("PutLogs", ["disconnect"]);
      },
    ),
  );
  it(
    "waits when it writes too fast",
    asAccount(
      Effect.flatMap(SLS.PutLogs(app), (put) => put({ logs: [{ contents: { a: "1" } }] })),
      (_, w) => {
        expect(w.count("PutLogs")).toBe(2);
        expect(stored(w)).toHaveLength(1);
      },
      (w) => {
        w.cloud.faults.set("PutLogs", [{ status: 403, code: "WriteQuotaExceed" }]);
      },
    ),
  );
});

describe("GetLogs", () => {
  /** Ten logs, one each minute, with every other one an error of the shop. */
  const seed = (w: World) => {
    for (let minute = 0; minute < 10; minute++)
      stored(w).push({
        __time__: String(at(minute).getTime() / 1000),
        __topic__: minute < 5 ? "early" : "late",
        __source__: "",
        level: minute % 2 ? "error" : "info",
        minute: String(minute),
      });
  };
  it(
    "may read its logstore and nothing else",
    deployed("GetLogs", (store) => SLS.GetLogs(store)),
  );
  it(
    "finds logs by time, query and topic, in pages and in either order",
    asAccount(
      Effect.gen(function* () {
        const get = yield* SLS.GetLogs(app);
        const minutes = (request: Partial<Aliyun.SLS.GetLogsRequest>) =>
          Effect.map(get({ ...hour, ...request }), ({ logs: rows }) =>
            rows.map((row) => Number(row.minute)),
          );
        return {
          all: yield* minutes({}),
          some: yield* minutes({ from: at(2), to: at(4) }),
          errors: yield* minutes({ query: "level: error" }),
          late: yield* minutes({ topic: "late", line: 2, offset: 1 }),
          last: yield* minutes({ reverse: true, line: 1 }),
          untyped: yield* minutes({ reverse: "false" as unknown as boolean, line: 1 }),
          count: yield* get({ ...hour, query: "level: error | SELECT count(*) AS count" }),
          none: yield* get({ from: at(20), to: at(21) }),
        };
      }),
      (found) => {
        expect(found).toEqual({
          all: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9],
          some: [2, 3],
          errors: [1, 3, 5, 7, 9],
          late: [6, 7],
          last: [9],
          untyped: [0],
          count: { logs: [{ count: "5" }], complete: true },
          none: { logs: [], complete: true },
        });
      },
      seed,
    ),
  );
  it(
    "says when Log Service did not get through all of the logs",
    asAccount(
      Effect.flatMap(SLS.GetLogs(app), (get) => get(hour)),
      ({ logs: rows, complete }) => {
        expect(rows).toHaveLength(10);
        expect(complete).toBe(false);
      },
      (w) => {
        seed(w);
        w.cloud.services.settings.incompleteSearch = true;
      },
    ),
  );
  it(
    "asks again when an answer got lost, and says which times and indexes do not work",
    asAccount(
      Effect.gen(function* () {
        const get = yield* SLS.GetLogs(app);
        const bare = yield* SLS.GetLogs({ ...app, logstoreName: "app-other" });
        const { logs: rows } = yield* get(hour);
        const same = { from: at(1), to: new Date(at(1).getTime() + 500) };
        return [rows, yield* Effect.flip(get(same)), yield* Effect.flip(bare(hour))] as const;
      }),
      ([rows, same, bare], w) => {
        expect(rows).toHaveLength(10);
        expect(same).toBeInstanceOf(Aliyun.AliyunValidationError);
        expect(bare).toMatchObject({ status: 400, code: "IndexConfigNotExist" });
        expect(w.count("GetLogsV2")).toBe(3);
      },
      (w) => {
        seed(w);
        w.cloud.faults.set("GetLogsV2", ["disconnect"]);
      },
    ),
  );
});
