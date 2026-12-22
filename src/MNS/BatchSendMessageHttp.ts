import { Effect, Layer } from "effect";
import { z } from "zod";
import * as AliyunBindings from "../AliyunBindings.js";
import { invalid, type AliyunError } from "../Errors.js";
import { many } from "../Protocol/xml.js";
import {
  acceptedSchema,
  document,
  locateQueue,
  messageElements,
  queueLabel,
  queueMessagesArn,
  type EndpointOption,
  type MessageEntry,
  type QueueTarget,
} from "./api.js";
import { BatchSendMessage, type BatchSendResult } from "./BatchSendMessage.js";

const TAG = "Aliyun.MNS.BatchSendMessage";
const refusedSchema = z
  .object({ ErrorCode: z.string(), ErrorMessage: z.string() })
  .transform((m) => ({ errorCode: m.ErrorCode, errorMessage: m.ErrorMessage }));
const schema = (count: number) =>
  z.object({
    // Without an answer for every message, nobody can tell which ones arrived.
    Messages: z.object({
      Message: many(z.union([refusedSchema, acceptedSchema])).refine((m) => m.length === count),
    }),
  });
export const BatchSendMessageHttp = Layer.effect(
  BatchSendMessage,
  Effect.gen(function* () {
    const bind = yield* AliyunBindings.Bind;
    return Effect.fn(function* (queue: QueueTarget, options: EndpointOption = {}) {
      const internal = options.internal === true;
      const label = queueLabel(queue);
      const target = yield* locateQueue(queue);
      const resolve = yield* AliyunBindings.makeClientResolver;
      if (!globalThis.__ALCHEMY_RUNTIME__)
        yield* bind`${TAG}(${label})`({
          policyStatements: [
            { Effect: "Allow", Action: ["mns:SendMessage"], Resource: [queueMessagesArn(queue)] },
          ],
        });
      return (messages: readonly MessageEntry[]): Effect.Effect<BatchSendResult[], AliyunError> =>
        Effect.gen(function* () {
          if (messages.length < 1 || messages.length > 16)
            return yield* invalid("A batch has 1 to 16 messages");
          const { path, region } = yield* target;
          const entries = yield* Effect.forEach(messages, ({ body, delaySeconds }) =>
            messageElements(body, { DelaySeconds: delaySeconds }),
          );
          const c = yield* resolve(region);
          const answer = yield* c.mns("BatchSendMessage", "POST", path, schema(messages.length), {
            body: document("Messages", entries.map((e) => `<Message>${e}</Message>`).join("")),
            internal,
            resultRoot: "Messages",
          });
          return answer.Messages.Message;
        }).pipe(Effect.withSpan(`${TAG}(${label})`));
    });
  }),
);
