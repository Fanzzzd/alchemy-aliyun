import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { EndpointOption, MessageEntry, QueueTarget, SentMessage } from "./api.js";

/** What became of one message: MNS took it, or says why not. */
export type BatchSendResult =
  | (SentMessage & { errorCode?: undefined })
  | { messageId?: undefined; errorCode: string; errorMessage: string };
/**
 * Send up to 16 messages to a queue in one request. It grants `mns:SendMessage` on
 * that queue alone.
 *
 * ```ts
 * const send = yield* Aliyun.MNS.BatchSendMessage(queue);
 * const results = yield* send([{ body: "a" }, { body: "b" }]);
 * const failed = results.filter((result) => result.errorCode);
 * ```
 *
 * The results are in the order of the messages. MNS may take only some of them, which
 * does not fail the request, so check every `errorCode`.
 */
export interface BatchSendMessage extends Binding.Service<
  BatchSendMessage,
  "Aliyun.MNS.BatchSendMessage",
  (
    queue: QueueTarget,
    options?: EndpointOption,
  ) => Effect.Effect<
    (messages: readonly MessageEntry[]) => Effect.Effect<BatchSendResult[], AliyunError>
  >
> {}
export const BatchSendMessage = Binding.Service<BatchSendMessage>("Aliyun.MNS.BatchSendMessage");
