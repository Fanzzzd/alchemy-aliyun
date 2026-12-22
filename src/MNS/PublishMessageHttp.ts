import { Effect, Layer } from "effect";
import { z } from "zod";
import * as AliyunBindings from "../AliyunBindings.js";
import { invalid, type AliyunError } from "../Errors.js";
import {
  acceptedSchema,
  document,
  locateTopic,
  messageElements,
  topicLabel,
  topicMessagesArn,
  type EndpointOption,
  type SentMessage,
  type TopicTarget,
} from "./api.js";
import { PublishMessage, type PublishMessageRequest } from "./PublishMessage.js";

const TAG = "Aliyun.MNS.PublishMessage";
const schema = z.object({ Message: acceptedSchema });
export const PublishMessageHttp = Layer.effect(
  PublishMessage,
  Effect.gen(function* () {
    const bind = yield* AliyunBindings.Bind;
    return Effect.fn(function* (topic: TopicTarget, options: EndpointOption = {}) {
      const internal = options.internal === true;
      const label = topicLabel(topic);
      const target = yield* locateTopic(topic);
      const resolve = yield* AliyunBindings.makeClientResolver;
      if (!globalThis.__ALCHEMY_RUNTIME__)
        yield* bind`${TAG}(${label})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: ["mns:PublishMessage"],
              Resource: [topicMessagesArn(topic)],
            },
          ],
        });
      return ({
        body,
        messageTag,
      }: PublishMessageRequest): Effect.Effect<SentMessage, AliyunError> =>
        Effect.gen(function* () {
          if (messageTag !== undefined && !/^.{1,16}$/s.test(messageTag))
            return yield* invalid("A message tag has 1 to 16 characters");
          const { path, region } = yield* target;
          const message = yield* messageElements(body, { MessageTag: messageTag });
          const c = yield* resolve(region);
          const answer = yield* c.mns("PublishMessage", "POST", path, schema, {
            body: document("Message", message),
            internal,
          });
          return answer.Message;
        }).pipe(Effect.withSpan(`${TAG}(${label})`));
    });
  }),
);
