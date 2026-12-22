import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { EndpointOption, MessageEntry, SentMessage, TopicTarget } from "./api.js";

export interface PublishMessageRequest extends Pick<MessageEntry, "body"> {
  /** Only subscriptions with this `filterTag`, or without one, get the message. Up to 16 characters. */
  messageTag?: string;
}
/**
 * Send a message to every subscription of a topic. It grants `mns:PublishMessage` on
 * that topic alone.
 *
 * ```ts
 * const publish = yield* Aliyun.MNS.PublishMessage(topic);
 * yield* publish({ body: "order 42", messageTag: "created" });
 * ```
 *
 * A failure with `uncertain` set may have sent the message. Repeating it can send it twice.
 */
export interface PublishMessage extends Binding.Service<
  PublishMessage,
  "Aliyun.MNS.PublishMessage",
  (
    topic: TopicTarget,
    options?: EndpointOption,
  ) => Effect.Effect<(message: PublishMessageRequest) => Effect.Effect<SentMessage, AliyunError>>
> {}
export const PublishMessage = Binding.Service<PublishMessage>("Aliyun.MNS.PublishMessage");
