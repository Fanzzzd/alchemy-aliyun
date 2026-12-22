import { Effect, Layer } from "effect";
import { z } from "zod";
import * as AliyunBindings from "../AliyunBindings.js";
import type { AliyunError } from "../Errors.js";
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
  type SentMessage,
} from "./api.js";
import { SendMessage } from "./SendMessage.js";

const TAG = "Aliyun.MNS.SendMessage";
const schema = z.object({ Message: acceptedSchema });
export const SendMessageHttp = Layer.effect(
  SendMessage,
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
      return ({ body, delaySeconds }: MessageEntry): Effect.Effect<SentMessage, AliyunError> =>
        Effect.gen(function* () {
          const { path, region } = yield* target;
          const message = yield* messageElements(body, { DelaySeconds: delaySeconds });
          const c = yield* resolve(region);
          const answer = yield* c.mns("SendMessage", "POST", path, schema, {
            body: document("Message", message),
            internal,
          });
          return answer.Message;
        }).pipe(Effect.withSpan(`${TAG}(${label})`));
    });
  }),
);
