import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { EndpointOption, QueueTarget } from "./api.js";

export interface ReceiveMessageRequest {
  /** From 1 to 16. @default 1 */
  maxMessages?: number;
  /** Seconds to wait for a message, up to 30. @default the `pollingWaitSeconds` of the queue */
  waitSeconds?: number;
}
export interface ReceivedMessage {
  messageId: string;
  body: string;
  /** The MD5 of the body, in hexadecimal. */
  bodyMd5: string;
  /** Deletes the message until `nextVisibleTime`. */
  receiptHandle: string;
  enqueueTime: Date;
  /** When others can receive the message again. */
  nextVisibleTime: Date;
  firstDequeueTime: Date;
  /** How often it was received, this time included. */
  dequeueCount: number;
}
/**
 * Receive messages from a queue. It grants `mns:ReceiveMessage` on that queue alone.
 *
 * ```ts
 * const receive = yield* Aliyun.MNS.ReceiveMessage(queue);
 * const remove = yield* Aliyun.MNS.DeleteMessage(queue);
 * for (const { body, receiptHandle } of yield* receive({ maxMessages: 16, waitSeconds: 10 })) {
 *   yield* handle(body);
 *   yield* remove({ receiptHandle });
 * }
 * ```
 *
 * An empty queue gives an empty list. A received message is only hidden for the
 * `visibilityTimeout` of the queue. Delete it, or it comes back.
 */
export interface ReceiveMessage extends Binding.Service<
  ReceiveMessage,
  "Aliyun.MNS.ReceiveMessage",
  (
    queue: QueueTarget,
    options?: EndpointOption,
  ) => Effect.Effect<
    (request?: ReceiveMessageRequest) => Effect.Effect<ReceivedMessage[], AliyunError>
  >
> {}
export const ReceiveMessage = Binding.Service<ReceiveMessage>("Aliyun.MNS.ReceiveMessage");
