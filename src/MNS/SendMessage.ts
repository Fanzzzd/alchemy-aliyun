import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { EndpointOption, MessageEntry, QueueTarget, SentMessage } from "./api.js";

/**
 * Send a message to a queue. It grants `mns:SendMessage` on that queue alone.
 *
 * ```ts
 * const send = yield* Aliyun.MNS.SendMessage(queue);
 * yield* send({ body: JSON.stringify({ order: 42 }) });
 * ```
 *
 * A failure with `uncertain` set may have sent the message. Repeating it can send it twice.
 */
export interface SendMessage extends Binding.Service<
  SendMessage,
  "Aliyun.MNS.SendMessage",
  (
    queue: QueueTarget,
    options?: EndpointOption,
  ) => Effect.Effect<(message: MessageEntry) => Effect.Effect<SentMessage, AliyunError>>
> {}
export const SendMessage = Binding.Service<SendMessage>("Aliyun.MNS.SendMessage");
