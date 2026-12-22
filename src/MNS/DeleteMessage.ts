import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { EndpointOption, QueueTarget } from "./api.js";

export interface DeleteMessageRequest {
  /** From {@link ReceiveMessage}. */
  receiptHandle: string;
}
/**
 * Delete a received message, which ends its processing. It grants `mns:DeleteMessage`
 * on that queue alone.
 *
 * ```ts
 * const remove = yield* Aliyun.MNS.DeleteMessage(queue);
 * yield* remove({ receiptHandle });
 * ```
 *
 * It fails with `AliyunNotFoundError` when the message became visible again first. Then
 * somebody else may receive it.
 */
export interface DeleteMessage extends Binding.Service<
  DeleteMessage,
  "Aliyun.MNS.DeleteMessage",
  (
    queue: QueueTarget,
    options?: EndpointOption,
  ) => Effect.Effect<(request: DeleteMessageRequest) => Effect.Effect<void, AliyunError>>
> {}
export const DeleteMessage = Binding.Service<DeleteMessage>("Aliyun.MNS.DeleteMessage");
