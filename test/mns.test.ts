import { describe, expect, it, vi } from "vitest";
import { Effect } from "effect";
import * as Aliyun from "../src/index.ts";
import { failure, halfway, inCloud, lost, type World } from "./world.ts";

const { MNS } = Aliyun;
const queueOf = (w: World, name = "jobs") => w.cloud.services.queues.get(name);

describe("Queue", () => {
  it(
    "is created, stays, changes in place, repairs drift, is replaced and goes",
    inCloud(async (w) => {
      let props: Aliyun.MNS.QueueProps = { queueName: "jobs", visibilityTimeout: 60 };
      const stack = Effect.suspend(() => MNS.Queue("Jobs", props));
      const defaults = {
        delaySeconds: 0,
        maximumMessageSize: 65536,
        messageRetentionPeriod: 345600,
        visibilityTimeout: 30,
        pollingWaitSeconds: 0,
        loggingEnabled: false,
      };
      const names = {
        queueName: "jobs",
        region: "cn-hongkong",
        // RAM and subscriptions write the same queue in two ways.
        arn: "acs:mns:cn-hongkong:123456:/queues/jobs",
        endpoint: "acs:mns:cn-hongkong:123456:queues/jobs",
      };
      expect((await w.deploy(stack)).outputs).toEqual({
        ...names,
        ...defaults,
        visibilityTimeout: 60,
      });
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 1 });
      expect(await w.drifted(stack)).toEqual([]);
      queueOf(w).settings.DelaySeconds = "5";
      expect(await w.drifted(stack)).toEqual(["Jobs"]);

      const settings = {
        delaySeconds: 10,
        maximumMessageSize: 2048,
        messageRetentionPeriod: 60,
        visibilityTimeout: 1,
        pollingWaitSeconds: 30,
        loggingEnabled: true,
      };
      props = { queueName: "jobs", ...settings };
      expect(await w.deploy(stack)).toMatchObject({
        summary: { update: 1 },
        outputs: { ...names, ...settings },
      });
      // What is no longer in the props gets its default back.
      props = { queueName: "jobs" };
      expect((await w.deploy(stack)).outputs).toEqual({ ...names, ...defaults });

      props = {};
      expect(await w.deploy(stack)).toMatchObject({
        summary: { noop: 1 },
        outputs: { queueName: "jobs" },
      });
      props = { queueName: "tasks" };
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 1 });
      expect([...w.cloud.services.queues.keys()]).toEqual(["tasks"]);
      w.cloud.services.queues.clear();
      await w.destroy(stack);
      expect(w.count("DeleteQueue")).toBe(2);
    }),
  );
  it(
    "takes over a queue only when told to",
    inCloud(async (w) => {
      const put = { method: "PUT", path: "/queues/jobs", search: "" };
      const body = '<Queue xmlns="mns"><DelaySeconds>1</DelaySeconds></Queue>';
      expect(w.cloud.services.mns({ ...put, body }).status).toBe(201);
      const stack = MNS.Queue("Jobs", { queueName: "jobs", delaySeconds: 2 });
      await expect(w.deploy(stack)).rejects.toThrow(/not owned/);
      expect(queueOf(w).settings.DelaySeconds).toBe("1");
      await w.adopt(stack);
      expect(queueOf(w).settings.DelaySeconds).toBe("2");
    }),
  );
  it(
    "repeats a create whose answer got lost, and finishes one that stopped halfway",
    inCloud(async (w) => {
      const stack = MNS.Queue("Jobs", { delaySeconds: 3 });
      w.cloud.faults.set("CreateQueue", [lost]);
      w.cloud.faults.set("GetQueueAttributes", halfway());
      expect(await failure(w, stack)).toContain("AccessDenied");
      expect(w.count("CreateQueue")).toBe(2);
      expect((await w.deploy(stack)).outputs).toMatchObject({
        queueName: expect.stringMatching(/^world-jobs-[a-z0-9-]+$/),
        delaySeconds: 3,
      });
      expect(w.count("SetQueueAttributes")).toBe(1);
      expect(w.cloud.services.queues.size).toBe(1);
    }),
  );
  it(
    "waits until a new queue shows",
    inCloud(async (w) => {
      w.cloud.services.settings.hiddenReads = 3;
      expect((await w.deploy(MNS.Queue("Slow"))).summary).toMatchObject({ create: 1 });
      // One look before the create, three without an answer, and one with it.
      expect(w.count("GetQueueAttributes")).toBe(5);
    }),
  );
  it(
    "turns the log on by true alone, and refuses names that MNS does not take",
    inCloud(async (w) => {
      const loggingEnabled = "false" as unknown as boolean;
      await w.deploy(MNS.Queue("Jobs", { queueName: "jobs", loggingEnabled }));
      expect(queueOf(w).settings.LoggingEnabled).toBe("False");
      for (const queueName of ["-a", "a_b", "a/messages", "a".repeat(256)])
        expect(await failure(w, MNS.Queue("Bad", { queueName }))).toContain("A queue name is");
      expect(w.count("CreateQueue")).toBe(1);
    }),
  );
});

describe("Topic", () => {
  it(
    "is created, changes in place, is replaced and goes",
    inCloud(async (w) => {
      const { topics } = w.cloud.services;
      let props: Aliyun.MNS.TopicProps = { topicName: "news", maximumMessageSize: 1024 };
      const stack = Effect.suspend(() => MNS.Topic("News", props));
      expect((await w.deploy(stack)).outputs).toEqual({
        topicName: "news",
        region: "cn-hongkong",
        arn: "acs:mns:cn-hongkong:123456:/topics/news",
        maximumMessageSize: 1024,
        loggingEnabled: false,
      });
      expect(await w.drifted(stack)).toEqual([]);
      topics.get("news").settings.MaximumMessageSize = "4096";
      expect(await w.drifted(stack)).toEqual(["News"]);
      props = { topicName: "news", loggingEnabled: true };
      expect(await w.deploy(stack)).toMatchObject({
        summary: { update: 1 },
        outputs: { maximumMessageSize: 65536, loggingEnabled: true },
      });
      props = { topicName: "events" };
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 1 });
      expect([...topics.keys()]).toEqual(["events"]);
      await w.destroy(stack);
      expect(topics.size).toBe(0);
    }),
  );
  it(
    "finishes a create whose answer got lost",
    inCloud(async (w) => {
      w.cloud.faults.set("CreateTopic", [lost]);
      w.cloud.faults.set("GetTopicAttributes", halfway());
      expect(await failure(w, MNS.Topic("News"))).toContain("AccessDenied");
      await w.deploy(MNS.Topic("News"));
      expect(w.cloud.services.topics.size).toBe(1);
      // A name that does not fit is never part of a request.
      const before = w.cloud.actions.length;
      expect(await failure(w, MNS.Topic("Bad", { topicName: "a/messages" }))).toContain(
        "A topic name is",
      );
      expect(w.cloud.actions.slice(before)).not.toContain("PublishMessage");
    }),
  );
});

describe("Subscription", () => {
  type Change = Partial<Aliyun.MNS.SubscriptionProps> & { topic?: string };
  const fanOut = ({ topic: topicName = "news", ...change }: Change) =>
    Effect.gen(function* () {
      const topic = yield* MNS.Topic("News", { topicName });
      const queue = yield* MNS.Queue("Jobs", { queueName: "jobs" });
      return yield* MNS.Subscription("Fan", {
        topicName: topic.topicName,
        subscriptionName: "fan",
        endpoint: queue.endpoint,
        ...change,
      });
    });
  it(
    "is created, changes what it can in place, and makes room for the rest",
    inCloud(async (w) => {
      const { subscriptions } = w.cloud.services;
      let change: Change = {};
      const stack = Effect.suspend(() => fanOut(change));
      const first = (await w.deploy(stack)).outputs;
      expect(first).toEqual({
        topicName: "news",
        subscriptionName: "fan",
        region: "cn-hongkong",
        arn: "acs:mns:cn-hongkong:123456:/topics/news/subscriptions/fan",
        endpoint: "acs:mns:cn-hongkong:123456:queues/jobs",
        notifyStrategy: "BACKOFF_RETRY",
        notifyContentFormat: "XML",
      });
      // The default that is written out is no change.
      change = { notifyContentFormat: "XML" };
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 3 });
      expect(await w.drifted(stack)).toEqual([]);
      change = { notifyStrategy: "EXPONENTIAL_DECAY_RETRY" };
      expect(await w.deploy(stack)).toMatchObject({
        summary: { update: 1, replace: 0 },
        outputs: { ...Object(first), ...change },
      });
      // These cannot change, and MNS knows one subscription of a name.
      for (const next of [
        { notifyContentFormat: "SIMPLIFIED" },
        { filterTag: "urgent" },
        { filterTag: "urgent " },
        { endpoint: "http://example.com/hook" },
      ] as const) {
        change = next;
        expect(await w.deploy(stack)).toMatchObject({
          summary: { replace: 1 },
          outputs: { subscriptionName: "fan", ...next },
        });
        expect([...subscriptions.keys()]).toEqual(["news/fan"]);
      }
      // A topic takes its subscriptions with it.
      change = { topic: "events" };
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 2 });
      expect([...subscriptions.keys()]).toEqual(["events/fan"]);
      subscriptions.clear();
      await w.destroy(stack);
      expect(w.cloud.services.topics.size + w.cloud.services.queues.size).toBe(0);
    }),
  );
  const here = { region: "cn-hongkong" } as const;
  const hook = "http://example.com/hook";
  it.each<[string, Change, Change]>([
    ["starts to name the region it is in", {}, here],
    ["stops naming the region it is in", here, {}],
  ])("makes room for a replacement that %s", (_, before, after) =>
    inCloud(async (w) => {
      await w.deploy(fanOut(before));
      const next = fanOut({ ...after, endpoint: hook });
      expect(await w.deploy(next)).toMatchObject({
        summary: { replace: 1 },
        outputs: { subscriptionName: "fan", endpoint: hook },
      });
      const writes = w.cloud.actions.filter((action) => /subscribe$|^SetSub/i.test(action));
      expect(writes).toEqual(["Subscribe", "Unsubscribe", "Subscribe"]);
      expect([...w.cloud.services.subscriptions.keys()]).toEqual(["news/fan"]);
    })(),
  );
  it.each<[string, Change]>([
    ["no", {}],
    ["an undefined", { filterTag: undefined }],
    ["an empty", { filterTag: "" }],
  ])("is replaced by one that filters nothing for %s tag", (_, untagged) =>
    inCloud(async (w) => {
      const { subscriptions } = w.cloud.services;
      await w.deploy(fanOut({ filterTag: "foo" }));
      expect(subscriptions.get("news/fan").settings).toMatchObject({ FilterTag: "foo" });
      w.cloud.actions.length = 0;
      const { summary, outputs } = await w.deploy(fanOut(untagged));
      expect(summary).toMatchObject({ replace: 1, noop: 2 });
      expect(outputs).toMatchObject({ subscriptionName: "fan" });
      expect(outputs).not.toHaveProperty("filterTag");
      // MNS knows one subscription of a name, so the old one goes first.
      const writes = w.cloud.actions.filter((action) => !action.startsWith("Get"));
      expect(writes).toEqual(["Unsubscribe", "Subscribe"]);
      expect([...subscriptions.keys()]).toEqual(["news/fan"]);
      expect(subscriptions.get("news/fan").settings.FilterTag).toBeFalsy();
      // Every way to say that there is no tag is the same.
      for (const same of [{}, { filterTag: "" }, { filterTag: undefined }])
        expect((await w.deploy(fanOut(same))).summary).toMatchObject({ noop: 3 });
    })(),
  );
  it(
    "gets another generated name when its tag goes",
    inCloud(async (w) => {
      const { subscriptions } = w.cloud.services;
      const unnamed = { subscriptionName: undefined };
      await w.deploy(fanOut({ ...unnamed, filterTag: "foo" }));
      const [old] = subscriptions.keys();
      expect((await w.deploy(fanOut(unnamed))).summary).toMatchObject({ replace: 1 });
      expect([...subscriptions.keys()]).toEqual([expect.stringMatching(/^news\/world-fan-/)]);
      expect(subscriptions.has(old)).toBe(false);
    }),
  );
  /** Another way to deliver the same messages, which somebody else set up. */
  const others: [field: string, theirs: Change, ours?: Change][] = [
    ["endpoint", { endpoint: hook }],
    ["filterTag", { filterTag: "urgent" }],
    ["filterTag", {}, { filterTag: "urgent" }],
    ["notifyContentFormat", { notifyContentFormat: "JSON" }],
  ];
  it.each(others)(
    "does not take over a subscription with another %s: %j",
    (field, theirs, ours = {}) =>
      inCloud(async (w) => {
        const { subscriptions } = w.cloud.services;
        await w.deploy(fanOut(theirs));
        const before = structuredClone(subscriptions.get("news/fan"));
        // Another stack, which does not know this subscription.
        const mine = Effect.gen(function* () {
          return yield* MNS.Subscription("Mine", {
            topicName: "news",
            subscriptionName: "fan",
            endpoint: "acs:mns:cn-hongkong:123456:queues/jobs",
            notifyStrategy: "EXPONENTIAL_DECAY_RETRY",
            ...ours,
          });
        });
        const both = Effect.andThen(fanOut(theirs), mine);
        w.cloud.actions.length = 0;
        const writes = () => w.cloud.actions.filter((action) => !action.startsWith("Get"));
        expect(await failure(w, both)).toContain("not owned");
        const problem = `MNS subscription fan of topic news exists with another ${field}, which cannot change`;
        await expect(w.adopt(both)).rejects.toThrow(problem);
        expect(writes()).toEqual([]);
        // Or it shows up after the deployment looked for it.
        w.cloud.faults.set("GetSubscriptionAttributes", [
          { status: 404, code: "SubscriptionNotExist" },
        ]);
        expect(await failure(w, both)).toContain(problem);
        expect(writes()).toEqual([]);
        expect(subscriptions.get("news/fan")).toEqual(before);
      })(),
  );
  it.each([
    ["endpoint", "Endpoint", "http://example.com/old"],
    ["filterTag", "FilterTag", "old"],
    ["notifyContentFormat", "NotifyContentFormat", "JSON"],
  ])("waits until MNS shows the %s it was given", (_, name, old) =>
    inCloud(async (w) => {
      const { subscriptions } = w.cloud.services;
      const row = subscriptions.get.bind(subscriptions);
      let stale = 2;
      vi.spyOn(subscriptions, "get").mockImplementation((key: string) => {
        const live = row(key);
        return live && stale-- > 0 ? { settings: { ...live.settings, [name]: old } } : live;
      });
      const { outputs } = await w.deploy(fanOut({ filterTag: "urgent" }));
      expect(outputs).toMatchObject({
        endpoint: "acs:mns:cn-hongkong:123456:queues/jobs",
        filterTag: "urgent",
        notifyContentFormat: "XML",
      });
      // One look for the plan, one before the create, and three until it shows.
      expect(w.count("GetSubscriptionAttributes")).toBe(5);
    })(),
  );
  it(
    "takes over a subscription that delivers to the same place, only when told to",
    inCloud(async (w) => {
      const { mns, subscriptions } = w.cloud.services;
      const put = (path: string, root: string, fields = "") =>
        mns({ method: "PUT", path, search: "", body: `<${root} xmlns="mns">${fields}</${root}>` });
      put("/topics/news", "Topic");
      put(
        "/topics/news/subscriptions/fan",
        "Subscription",
        `<Endpoint>${hook}</Endpoint><FilterTag>urgent</FilterTag><NotifyContentFormat>JSON</NotifyContentFormat>`,
      );
      const stack = MNS.Subscription("Fan", {
        topicName: "news",
        subscriptionName: "fan",
        endpoint: hook,
        filterTag: "urgent",
        notifyContentFormat: "JSON",
        notifyStrategy: "EXPONENTIAL_DECAY_RETRY",
      });
      expect(await failure(w, stack)).toContain("not owned");
      await w.adopt(stack);
      expect(subscriptions.get("news/fan").settings).toMatchObject({
        Endpoint: hook,
        NotifyStrategy: "EXPONENTIAL_DECAY_RETRY",
      });
      expect(w.count("Subscribe")).toBe(0);
    }),
  );
  it(
    "does not change what somebody put in the place of its own",
    inCloud(async (w) => {
      await w.deploy(fanOut({}));
      const { settings } = w.cloud.services.subscriptions.get("news/fan");
      settings.Endpoint = hook;
      const changed = fanOut({ notifyStrategy: "EXPONENTIAL_DECAY_RETRY" });
      expect(await failure(w, changed)).toContain("exists with another endpoint");
      expect(settings.NotifyStrategy).toBe("BACKOFF_RETRY");
      // Once it is gone, the deployment makes its own again.
      w.cloud.services.subscriptions.clear();
      expect((await w.deploy(changed)).outputs).toMatchObject({
        endpoint: "acs:mns:cn-hongkong:123456:queues/jobs",
      });
    }),
  );
  it(
    "finishes a create whose answer got lost, and refuses a tag MNS does not take",
    inCloud(async (w) => {
      w.cloud.faults.set("Subscribe", [lost]);
      w.cloud.faults.set("GetSubscriptionAttributes", halfway());
      const stack = fanOut({ subscriptionName: undefined });
      expect(await failure(w, stack)).toContain("AccessDenied");
      await w.deploy(stack);
      expect([...w.cloud.services.subscriptions.keys()]).toEqual([
        expect.stringMatching(/^news\/world-fan-/),
      ]);
      const filterTag = "a".repeat(17);
      expect(await failure(w, fanOut({ subscriptionName: "tagged", filterTag }))).toContain(
        "A filter tag has 1 to 16 characters",
      );
    }),
  );
});
