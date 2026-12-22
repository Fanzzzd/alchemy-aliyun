import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { isResolved, type Diff } from "alchemy/Diff";
import type { Input } from "alchemy/Input";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { z } from "zod";
import { mnsArn } from "../Arn.js";
import { invalid } from "../Errors.js";
import { makingRoom, optional, physical, provider, replacement } from "../Lifecycle.js";
import { readBack } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";
import type { AliyunRegion } from "../Region.js";
import { checkName, document, elements } from "./api.js";

const strategies = z.enum(["BACKOFF_RETRY", "EXPONENTIAL_DECAY_RETRY"]);
const formats = z.enum(["XML", "JSON", "SIMPLIFIED"]);
export interface SubscriptionProps {
  /** Changing it replaces the subscription. */
  topicName: string;
  /** 1 to 255 letters, digits or `-`. Changing it replaces the subscription. @default generated */
  subscriptionName?: string;
  /** The region of the topic. Changing it replaces the subscription. @default the region of the credentials */
  region?: AliyunRegion;
  /**
   * Where the messages go: the `endpoint` of a {@link Queue}, a URL that starts with
   * `http://`, or a mail or text message address. Changing it replaces the subscription.
   */
  endpoint: string;
  /**
   * Only pass on messages with this tag, of up to 16 characters. Changing or removing it
   * replaces the subscription. @default none, which passes on every message
   */
  filterTag?: string;
  /** What to do when the endpoint does not take a message: three retries, or retries for a day. @default "BACKOFF_RETRY" */
  notifyStrategy?: z.infer<typeof strategies>;
  /**
   * What the endpoint gets: the message with its attributes, or with `SIMPLIFIED`
   * just the body. Changing it replaces the subscription. @default "XML"
   */
  notifyContentFormat?: z.infer<typeof formats>;
}
export interface SubscriptionAttributes {
  topicName: string;
  subscriptionName: string;
  region: string;
  arn: string;
  endpoint: string;
  filterTag?: string;
  notifyStrategy: z.infer<typeof strategies>;
  notifyContentFormat: z.infer<typeof formats>;
}
/** Passes the messages of a {@link Topic} on to a queue or another endpoint. */
export type Subscription = Resource<
  "Aliyun.MNS.Subscription",
  SubscriptionProps,
  SubscriptionAttributes
>;
export const Subscription = Resource<Subscription>("Aliyun.MNS.Subscription");

const schema = z.object({
  Subscription: z.object({
    Endpoint: z.string(),
    FilterTag: z.string().optional(),
    NotifyStrategy: strategies,
    NotifyContentFormat: formats,
  }),
});
const pathOf = (topicName: string, subscriptionName: string) =>
  `/topics/${topicName}/subscriptions/${subscriptionName}`;
const get = Effect.fn(function* (c: Client, topicName: string, subscriptionName: string) {
  yield* checkName("topic", topicName);
  yield* checkName("subscription", subscriptionName);
  const path = pathOf(topicName, subscriptionName);
  const row = yield* optional(c.mns("GetSubscriptionAttributes", "GET", path, schema));
  if (!row) return;
  const { Endpoint, FilterTag, NotifyStrategy, NotifyContentFormat } = row.Subscription;
  return {
    topicName,
    subscriptionName,
    region: c.region,
    arn: mnsArn(c.region, yield* c.accountId, path),
    endpoint: Endpoint,
    ...(FilterTag ? { filterTag: FilterTag } : {}),
    notifyStrategy: NotifyStrategy,
    notifyContentFormat: NotifyContentFormat,
  };
});
/** The tag it filters by. An empty one is none. */
const tagOf = (props: Input<SubscriptionProps>): unknown =>
  Reflect.get(props, "filterTag") || undefined;
/** Find what an existing subscription has otherwise, although MNS cannot change it. */
const mismatch = (live: SubscriptionAttributes, news: Input<SubscriptionProps>) => {
  const wanted: Record<"endpoint" | "filterTag" | "notifyContentFormat", unknown> = {
    endpoint: Reflect.get(news, "endpoint"),
    filterTag: tagOf(news),
    notifyContentFormat: Reflect.get(news, "notifyContentFormat") ?? "XML",
  };
  for (const key of ["endpoint", "filterTag", "notifyContentFormat"] as const) {
    if (isResolved(wanted[key]) && wanted[key] !== live[key])
      return invalid(
        `MNS subscription ${live.subscriptionName} of topic ${live.topicName} exists with another ${key}, which cannot change. Use another subscriptionName, or delete it first`,
      );
  }
};
export const subscriptionProvider = provider(Subscription, (client) => ({
  stables: [
    "topicName",
    "subscriptionName",
    "region",
    "arn",
    "endpoint",
    "filterTag",
    "notifyContentFormat",
  ],
  diff: ({ olds, news, output }) =>
    Effect.gen(function* () {
      const change = { client, olds, news, output };
      const changed = yield* replacement<SubscriptionProps>(
        // Without a tag in its props a subscription has none, whatever the deployed one has.
        { ...change, identityDefaults: { notifyContentFormat: "XML", filterTag: undefined } },
        ["topicName", "subscriptionName", "endpoint", "filterTag", "notifyContentFormat"],
      );
      // A space makes another tag.
      const tag = tagOf(news);
      const retagged = isResolved(tag) && tag !== tagOf(olds);
      const replaced = retagged ? ({ action: "replace" } satisfies Diff) : changed;
      const diff = yield* makingRoom(replaced, change, ["topicName", "subscriptionName"]);
      // The props of an adopted subscription are new, so nothing says that they changed.
      const other = output && diff?.action !== "replace" ? mismatch(output, news) : undefined;
      return other ? yield* other : diff;
    }),
  read: ({ output, olds, previous }) =>
    Effect.gen(function* () {
      const { topicName, subscriptionName } = output ?? olds ?? {};
      if (!topicName || !subscriptionName) return;
      const c = yield* client(output?.region ?? olds?.region);
      const live = yield* get(c, topicName, subscriptionName);
      return live && !output ? unownedUnlessPrevious(live, previous, "arn") : live;
    }),
  reconcile: ({ id, instanceId, news, output }) =>
    Effect.gen(function* () {
      const c = yield* client(news.region);
      const { topicName, notifyStrategy = "BACKOFF_RETRY", notifyContentFormat = "XML" } = news;
      const subscriptionName =
        output?.subscriptionName ?? (yield* physical(id, instanceId, news.subscriptionName));
      const filterTag = news.filterTag || undefined;
      if (filterTag !== undefined && !/^.{1,16}$/s.test(filterTag))
        return yield* invalid("A filter tag has 1 to 16 characters");
      const path = pathOf(topicName, subscriptionName);
      // A create that failed halfway leaves a subscription that state does not know yet, and
      // somebody can have made another one of this name.
      const live = yield* get(c, topicName, subscriptionName);
      const other = live && mismatch(live, news);
      if (other) return yield* other;
      yield* live
        ? c.mns("SetSubscriptionAttributes", "PUT", path, z.unknown(), {
            query: { metaoverride: true },
            body: document("Subscription", elements({ NotifyStrategy: notifyStrategy })),
          })
        : c.mns("Subscribe", "PUT", path, z.unknown(), {
            body: document(
              "Subscription",
              elements({
                Endpoint: news.endpoint,
                FilterTag: filterTag,
                NotifyStrategy: notifyStrategy,
                NotifyContentFormat: notifyContentFormat,
              }),
            ),
          });
      return yield* readBack(
        c,
        "MNS subscription " + subscriptionName,
        get(c, topicName, subscriptionName),
        (subscription) =>
          subscription.notifyStrategy === notifyStrategy && !mismatch(subscription, news),
      );
    }),
  delete: ({ output }) =>
    client(output.region).pipe(
      Effect.flatMap((c) =>
        optional(
          c.mns(
            "Unsubscribe",
            "DELETE",
            pathOf(output.topicName, output.subscriptionName),
            z.unknown(),
          ),
        ),
      ),
      Effect.asVoid,
    ),
}));
