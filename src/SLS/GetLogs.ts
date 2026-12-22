import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { LogstoreTarget } from "./api.js";

export interface GetLogsRequest {
  /** Logs from this time on, to the second. */
  from: Date;
  /** Logs before this time, to the second. */
  to: Date;
  /** What to search for, and with a `|` how to analyze it. @default every log */
  query?: string;
  topic?: string;
  /** Logs to return, up to 100. A query with SQL sets its own limit. @default 100 */
  line?: number;
  /** Logs to skip, for the next page. @default 0 */
  offset?: number;
  /** Newest logs first. @default false */
  reverse?: boolean;
}
export interface GetLogsResult {
  /** Every log or row, with its fields. `__time__` has the time in seconds. */
  logs: Record<string, string>[];
  /** Whether Log Service finished the search in time. If not, repeat the request for the rest. */
  complete: boolean;
}
/**
 * Search the logs of a logstore, which needs an `Aliyun.SLS.Index`. It grants
 * `log:GetLogStoreLogs` on that logstore alone.
 *
 * ```ts
 * const search = yield* Aliyun.SLS.GetLogs(logstore);
 * const { logs } = yield* search({
 *   from: new Date(Date.now() - 3_600_000),
 *   to: new Date(),
 *   query: "level: error | SELECT count(*) AS errors",
 * });
 * ```
 */
export interface GetLogs extends Binding.Service<
  GetLogs,
  "Aliyun.SLS.GetLogs",
  (
    logstore: LogstoreTarget,
  ) => Effect.Effect<(request: GetLogsRequest) => Effect.Effect<GetLogsResult, AliyunError>>
> {}
export const GetLogs = Binding.Service<GetLogs>("Aliyun.SLS.GetLogs");
