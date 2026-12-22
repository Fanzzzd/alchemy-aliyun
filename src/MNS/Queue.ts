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

/** The settings of a queue, each of which can change in place. */
export interface QueueSettings {
  /** Seconds until a new message can be received, up to 604800. @default 0 */
  delaySeconds?: number;
  /** Bytes a message body may have, from 1024 to 65536. @default 65536 */
  maximumMessageSize?: number;
  /** Seconds a message is kept, from 60 to 604800. @default 345600 */
  messageRetentionPeriod?: number;
  /** Seconds a received message stays hidden from others, from 1 to 43200. @default 30 */
  visibilityTimeout?: number;
  /** Seconds a receive request waits for a message, up to 30. @default 0 */
  pollingWaitSeconds?: number;
  /** Write a log of what happens to every message. @default false */
  loggingEnabled?: boolean;
}
export interface QueueProps extends QueueSettings {
  /** 1 to 255 letters, digits or `-`. Changing it replaces the queue. @default generated */
  queueName?: string;
  /** Changing it replaces the queue. @default the region of the credentials */
  region?: AliyunRegion;
}
export interface QueueAttributes extends Required<QueueSettings> {
  queueName: string;
  region: string;
  arn: string;
  /** Where a {@link Subscription} sends messages to reach this queue. */
  endpoint: string;
}
/**
 * A queue of Simple Message Queue, formerly MNS. Each message goes to one receiver,
 * which has to delete it.
 */
export type Queue = Resource<"Aliyun.MNS.Queue", QueueProps, QueueAttributes>;
export const Queue = Resource<Queue>("Aliyun.MNS.Queue");

const schema = z.object({
  Queue: z.object({
    QueueName: z.string(),
    DelaySeconds: numberSchema,
    MaximumMessageSize: numberSchema,
    MessageRetentionPeriod: numberSchema,
    VisibilityTimeout: numberSchema,
    PollingWaitSeconds: numberSchema,
    LoggingEnabled: flagSchema.default(false),
  }),
});
const get = Effect.fn(function* (c: Client, queueName: string) {
  yield* checkName("queue", queueName);
  const row = yield* optional(c.mns("GetQueueAttributes", "GET", "/queues/" + queueName, schema));
  if (!row) return;
  const accountId = yield* c.accountId;
  return {
    queueName,
    region: c.region,
    arn: mnsArn(c.region, accountId, "/queues/" + queueName),
    endpoint: mnsArn(c.region, accountId, "queues/" + queueName),
    delaySeconds: row.Queue.DelaySeconds,
    maximumMessageSize: row.Queue.MaximumMessageSize,
    messageRetentionPeriod: row.Queue.MessageRetentionPeriod,
    visibilityTimeout: row.Queue.VisibilityTimeout,
    pollingWaitSeconds: row.Queue.PollingWaitSeconds,
    loggingEnabled: row.Queue.LoggingEnabled,
  };
});
export const queueProvider = provider(Queue, (client) => ({
  stables: ["queueName", "region", "arn", "endpoint"],
  diff: ({ olds, news, output }) =>
    replacement<QueueProps>({ client, olds, news, output }, ["queueName"]),
  read: ({ output, olds }) =>
    Effect.gen(function* () {
      const name = output?.queueName ?? olds?.queueName;
      if (!name) return;
      const live = yield* get(yield* client(output?.region ?? olds?.region), name);
      return live && !output ? Unowned(live) : live;
    }),
  reconcile: ({ id, instanceId, news = {}, output }) =>
    Effect.gen(function* () {
      const c = yield* client(news.region);
      const queueName = output?.queueName ?? (yield* physical(id, instanceId, news.queueName));
      // Every setting is sent, so one that is no longer in the props gets its default back.
      const settings = {
        delaySeconds: news.delaySeconds ?? 0,
        maximumMessageSize: news.maximumMessageSize ?? 65_536,
        messageRetentionPeriod: news.messageRetentionPeriod ?? 345_600,
        visibilityTimeout: news.visibilityTimeout ?? 30,
        pollingWaitSeconds: news.pollingWaitSeconds ?? 0,
        loggingEnabled: news.loggingEnabled === true,
      };
      const body = document(
        "Queue",
        elements({
          DelaySeconds: settings.delaySeconds,
          MaximumMessageSize: settings.maximumMessageSize,
          MessageRetentionPeriod: settings.messageRetentionPeriod,
          VisibilityTimeout: settings.visibilityTimeout,
          PollingWaitSeconds: settings.pollingWaitSeconds,
          LoggingEnabled: flag(settings.loggingEnabled),
        }),
      );
      // A create that failed halfway leaves a queue that state does not know yet.
      const live = output ?? (yield* get(c, queueName));
      const path = "/queues/" + queueName;
      yield* live
        ? c.mns("SetQueueAttributes", "PUT", path, z.unknown(), {
            query: { metaoverride: true },
            body,
          })
        : c.mns("CreateQueue", "PUT", path, z.unknown(), { body });
      return yield* readBack(c, "MNS queue " + queueName, get(c, queueName), (queue) =>
        Object.entries(settings).every(
          ([name, value]) => queue[name as keyof QueueSettings] === value,
        ),
      );
    }),
  delete: ({ output }) =>
    client(output.region).pipe(
      Effect.flatMap((c) =>
        optional(c.mns("DeleteQueue", "DELETE", "/queues/" + output.queueName, z.unknown())),
      ),
      Effect.asVoid,
    ),
}));
