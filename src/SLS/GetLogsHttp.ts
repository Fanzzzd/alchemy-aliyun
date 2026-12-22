import { Effect, Layer } from "effect";
import { z } from "zod";
import * as AliyunBindings from "../AliyunBindings.js";
import { invalid, type AliyunError } from "../Errors.js";
import { locateLogstore, logstoreArn, logstoreLabel, type LogstoreTarget } from "./api.js";
import { GetLogs, type GetLogsRequest, type GetLogsResult } from "./GetLogs.js";

const TAG = "Aliyun.SLS.GetLogs";
const schema = z.object({
  meta: z.object({ progress: z.string() }),
  data: z.array(z.record(z.string(), z.string())).nullish(),
});
const seconds = (time: Date) => Math.floor(time.getTime() / 1000);
export const GetLogsHttp = Layer.effect(
  GetLogs,
  Effect.gen(function* () {
    const bind = yield* AliyunBindings.Bind;
    return Effect.fn(function* (logstore: LogstoreTarget) {
      const label = logstoreLabel(logstore);
      const target = yield* locateLogstore(logstore);
      const resolve = yield* AliyunBindings.makeClientResolver;
      if (!globalThis.__ALCHEMY_RUNTIME__)
        yield* bind`${TAG}(${label})`({
          policyStatements: [
            { Effect: "Allow", Action: ["log:GetLogStoreLogs"], Resource: [logstoreArn(logstore)] },
          ],
        });
      return (request: GetLogsRequest): Effect.Effect<GetLogsResult, AliyunError> =>
        Effect.gen(function* () {
          const { query = "", topic = "", line = 100, offset = 0, reverse } = request;
          const from = seconds(request.from),
            to = seconds(request.to);
          if (!(from < to)) return yield* invalid("from must be before to, by a second or more");
          const { project, logstore: name, region } = yield* target;
          const c = yield* resolve(region);
          const answer = yield* c.sls("GetLogsV2", "POST", `/logstores/${name}/logs`, schema, {
            project,
            json: { from, to, query, topic, line, offset, reverse: reverse === true },
            // It only reads, so a lost answer can be asked for again.
            repeatable: true,
          });
          return { logs: answer.data ?? [], complete: answer.meta.progress === "Complete" };
        }).pipe(Effect.withSpan(`${TAG}(${label})`));
    });
  }),
);
