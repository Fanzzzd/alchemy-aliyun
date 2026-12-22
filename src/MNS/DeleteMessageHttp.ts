import { Effect, Layer } from "effect";
import { z } from "zod";
import * as AliyunBindings from "../AliyunBindings.js";
import { invalid, type AliyunError } from "../Errors.js";
import {
  locateQueue,
  queueLabel,
  queueMessagesArn,
  type EndpointOption,
  type QueueTarget,
} from "./api.js";
import { DeleteMessage, type DeleteMessageRequest } from "./DeleteMessage.js";

const TAG = "Aliyun.MNS.DeleteMessage";
export const DeleteMessageHttp = Layer.effect(
  DeleteMessage,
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
            { Effect: "Allow", Action: ["mns:DeleteMessage"], Resource: [queueMessagesArn(queue)] },
          ],
        });
      return ({ receiptHandle }: DeleteMessageRequest): Effect.Effect<void, AliyunError> =>
        Effect.gen(function* () {
          if (!receiptHandle) return yield* invalid("A receipt handle is needed");
          const { path, region } = yield* target;
          const c = yield* resolve(region);
          yield* c.mns("DeleteMessage", "DELETE", path, z.unknown(), {
            query: { ReceiptHandle: receiptHandle },
            internal,
          });
        }).pipe(Effect.withSpan(`${TAG}(${label})`));
    });
  }),
);
