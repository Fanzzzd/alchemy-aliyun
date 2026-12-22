import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { LogstoreTarget } from "./api.js";

export interface LogEntry {
  /** To the second. @default the time of the request */
  time?: Date;
  /** The fields of the log, at least one. */
  contents: Readonly<Record<string, string>>;
}
export interface PutLogsRequest {
  /** At least one. Together they may have up to 10 MB. */
  logs: readonly LogEntry[];
  /** Groups the logs. Queries can ask for one topic. */
  topic?: string;
  /** Where the logs come from, e.g. an IP address. */
  source?: string;
  /** Written to every log as `__tag__:<name>`. */
  tags?: Readonly<Record<string, string>>;
}
/**
 * Write logs to a logstore. It grants `log:PostLogStoreLogs` on that logstore alone.
 *
 * ```ts
 * const put = yield* Aliyun.SLS.PutLogs(logstore);
 * yield* put({ topic: "orders", logs: [{ contents: { level: "info", order: "42" } }] });
 * ```
 *
 * Log Service takes all logs of a request or none. A failure with `uncertain` set may
 * have written them, and repeating it can write them twice.
 */
export interface PutLogs extends Binding.Service<
  PutLogs,
  "Aliyun.SLS.PutLogs",
  (
    logstore: LogstoreTarget,
  ) => Effect.Effect<(request: PutLogsRequest) => Effect.Effect<void, AliyunError>>
> {}
export const PutLogs = Binding.Service<PutLogs>("Aliyun.SLS.PutLogs");
