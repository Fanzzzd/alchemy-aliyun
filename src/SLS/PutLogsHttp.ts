import { Effect, Layer } from "effect";
import { z } from "zod";
import * as AliyunBindings from "../AliyunBindings.js";
import { invalid, type AliyunError } from "../Errors.js";
import { lz4Block } from "../Protocol/lz4.js";
import { locateLogstore, logstoreArn, logstoreLabel, type LogstoreTarget } from "./api.js";
import { encodeLogGroup } from "./logGroup.js";
import { PutLogs, type PutLogsRequest } from "./PutLogs.js";

const TAG = "Aliyun.SLS.PutLogs";
const MAX_BYTES = 10 * 1024 * 1024;
export const PutLogsHttp = Layer.effect(
  PutLogs,
  Effect.gen(function* () {
    const bind = yield* AliyunBindings.Bind;
    return Effect.fn(function* (logstore: LogstoreTarget) {
      const label = logstoreLabel(logstore);
      const target = yield* locateLogstore(logstore);
      const resolve = yield* AliyunBindings.makeClientResolver;
      if (!globalThis.__ALCHEMY_RUNTIME__)
        yield* bind`${TAG}(${label})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: ["log:PostLogStoreLogs"],
              Resource: [logstoreArn(logstore)],
            },
          ],
        });
      return (request: PutLogsRequest): Effect.Effect<void, AliyunError> =>
        Effect.gen(function* () {
          const { logs } = request;
          if (!logs.length || logs.some((log) => !Object.keys(log.contents).length))
            return yield* invalid("A request needs logs, and every log needs a field");
          if (logs.some(({ time }) => time && !(time.getTime() >= 0)))
            return yield* invalid("The time of a log is not a date after 1970");
          const raw = encodeLogGroup(request, new Date());
          if (raw.length > MAX_BYTES) return yield* invalid("A request has up to 10 MB of logs");
          const { project, logstore: name, region } = yield* target;
          const c = yield* resolve(region);
          yield* c.sls("PutLogs", "POST", `/logstores/${name}/shards/lb`, z.unknown(), {
            project,
            raw: {
              body: lz4Block(raw),
              rawSize: raw.length,
              headers: {
                "content-type": "application/x-protobuf",
                "x-log-compresstype": "lz4",
              },
            },
          });
        }).pipe(Effect.withSpan(`${TAG}(${label})`));
    });
  }),
);
