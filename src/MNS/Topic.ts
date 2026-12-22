import { Unowned } from "alchemy/AdoptPolicy";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { z } from "zod";
import { mnsArn } from "../Arn.js";
import { optional, physical, provider, replacement } from "../Lifecycle.js";
import { readBack } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";
import type { AliyunRegion } from "../Region.js";
import { checkName, document, elements, flag, flagSchema, numberSchema } from "./api.js";

export interface TopicProps {
  /** 1 to 255 letters, digits or `-`. Changing it replaces the topic. @default generated */
  topicName?: string;
  /** Changing it replaces the topic. @default the region of the credentials */
  region?: AliyunRegion;
  /** Bytes a message body may have, from 1024 to 65536. @default 65536 */
  maximumMessageSize?: number;
  /** Write a log of what happens to every message. @default false */
  loggingEnabled?: boolean;
}
export interface TopicAttributes {
  topicName: string;
  region: string;
  arn: string;
  maximumMessageSize: number;
  loggingEnabled: boolean;
}
/** A topic of Simple Message Queue. Each message goes to every {@link Subscription}. */
export type Topic = Resource<"Aliyun.MNS.Topic", TopicProps, TopicAttributes>;
export const Topic = Resource<Topic>("Aliyun.MNS.Topic");

const schema = z.object({
  Topic: z.object({
    TopicName: z.string(),
    MaximumMessageSize: numberSchema,
    LoggingEnabled: flagSchema.default(false),
  }),
});
const get = Effect.fn(function* (c: Client, topicName: string) {
  yield* checkName("topic", topicName);
  const row = yield* optional(c.mns("GetTopicAttributes", "GET", "/topics/" + topicName, schema));
  return (
    row && {
      topicName,
      region: c.region,
      arn: mnsArn(c.region, yield* c.accountId, "/topics/" + topicName),
      maximumMessageSize: row.Topic.MaximumMessageSize,
      loggingEnabled: row.Topic.LoggingEnabled,
    }
  );
});
export const topicProvider = provider(Topic, (client) => ({
  stables: ["topicName", "region", "arn"],
  diff: ({ olds, news, output }) =>
    replacement<TopicProps>({ client, olds, news, output }, ["topicName"]),
  read: ({ output, olds }) =>
    Effect.gen(function* () {
      const name = output?.topicName ?? olds?.topicName;
      if (!name) return;
      const live = yield* get(yield* client(output?.region ?? olds?.region), name);
      return live && !output ? Unowned(live) : live;
    }),
  reconcile: ({ id, instanceId, news = {}, output }) =>
    Effect.gen(function* () {
      const c = yield* client(news.region);
      const topicName = output?.topicName ?? (yield* physical(id, instanceId, news.topicName));
      const maximumMessageSize = news.maximumMessageSize ?? 65_536;
      const loggingEnabled = news.loggingEnabled === true;
      const body = document(
        "Topic",
        elements({
          MaximumMessageSize: maximumMessageSize,
          LoggingEnabled: flag(loggingEnabled),
        }),
      );
      // A create that failed halfway leaves a topic that state does not know yet.
      const live = output ?? (yield* get(c, topicName));
      const path = "/topics/" + topicName;
      yield* live
        ? c.mns("SetTopicAttributes", "PUT", path, z.unknown(), {
            query: { metaoverride: true },
            body,
          })
        : c.mns("CreateTopic", "PUT", path, z.unknown(), { body });
      return yield* readBack(
        c,
        "MNS topic " + topicName,
        get(c, topicName),
        (topic) =>
          topic.maximumMessageSize === maximumMessageSize &&
          topic.loggingEnabled === loggingEnabled,
      );
    }),
  delete: ({ output }) =>
    client(output.region).pipe(
      Effect.flatMap((c) =>
        optional(c.mns("DeleteTopic", "DELETE", "/topics/" + output.topicName, z.unknown())),
      ),
      Effect.asVoid,
    ),
}));
