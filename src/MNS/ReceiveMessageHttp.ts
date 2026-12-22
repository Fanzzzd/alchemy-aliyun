import { Effect, Layer } from "effect";
import { z } from "zod";
import * as AliyunBindings from "../AliyunBindings.js";
import { AliyunNotFoundError, invalid, type AliyunError } from "../Errors.js";
import { many } from "../Protocol/xml.js";
import {
  locateQueue,
  numberSchema,
  queueLabel,
  queueMessagesArn,
  type EndpointOption,
  type QueueTarget,
} from "./api.js";
import {
  ReceiveMessage,
  type ReceivedMessage,
  type ReceiveMessageRequest,
} from "./ReceiveMessage.js";

const TAG = "Aliyun.MNS.ReceiveMessage";
const time = numberSchema.transform((milliseconds) => new Date(milliseconds));
const message = z
  .object({
    MessageId: z.string(),
    MessageBody: z.string(),
    MessageBodyMD5: z.string(),
    ReceiptHandle: z.string(),
    EnqueueTime: time,
    NextVisibleTime: time,
    FirstDequeueTime: time,
    DequeueCount: numberSchema,
  })
  .transform((m): ReceivedMessage => ({
    messageId: m.MessageId,
    body: m.MessageBody,
    bodyMd5: m.MessageBodyMD5,
    receiptHandle: m.ReceiptHandle,
    enqueueTime: m.EnqueueTime,
    nextVisibleTime: m.NextVisibleTime,
    firstDequeueTime: m.FirstDequeueTime,
    dequeueCount: m.DequeueCount,
  }));
const schema = z.union([
  z.object({ Message: message }).transform((answer) => [answer.Message]),
  z
    .object({ Messages: z.object({ Message: many(message) }) })
    .transform((answer) => answer.Messages.Message),
]);
export const ReceiveMessageHttp = Layer.effect(
  ReceiveMessage,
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
            {
              Effect: "Allow",
              Action: ["mns:ReceiveMessage"],
              Resource: [queueMessagesArn(queue)],
            },
          ],
        });
      return ({ maxMessages = 1, waitSeconds }: ReceiveMessageRequest = {}): Effect.Effect<
        ReceivedMessage[],
        AliyunError
      > =>
        Effect.gen(function* () {
          if (!(maxMessages >= 1 && maxMessages <= 16))
            return yield* invalid("maxMessages must be between 1 and 16");
          if (waitSeconds !== undefined && !(waitSeconds >= 0 && waitSeconds <= 30))
            return yield* invalid("waitSeconds must be between 0 and 30");
          const { path, region } = yield* target;
          const c = yield* resolve(region);
          const batch = maxMessages > 1;
          return yield* c.mns(
            batch ? "BatchReceiveMessage" : "ReceiveMessage",
            "GET",
            path,
            schema,
            {
              query: { numOfMessages: batch ? maxMessages : undefined, waitseconds: waitSeconds },
              internal,
              // A message that was handed out is hidden. Asking again would hide more of them.
              repeatable: false,
            },
          );
        }).pipe(
          Effect.catchIf(
            (e) => e instanceof AliyunNotFoundError && e.code === "MessageNotExist",
            () => Effect.succeed([]),
          ),
          Effect.withSpan(`${TAG}(${label})`),
        );
    });
  }),
);
