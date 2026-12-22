import { describe, expect, it } from "vitest";
import { Effect, Fiber } from "effect";
import { HttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { createHash } from "node:crypto";
import * as Aliyun from "../src/index.ts";
import { inCloud, lost, nodeFunction, type Bindings, type World } from "./world.ts";

const { FC, MNS } = Aliyun;
type Attempt = Effect.Effect<unknown, unknown, Bindings>;
type Fault = NonNullable<ReturnType<World["cloud"]["faults"]["get"]>>[number];
const jobs = { queueName: "jobs" };
const news = { topicName: "news" };
const md5 = (text: string) => createHash("md5").update(text).digest("hex").toUpperCase();

/** Deploy two queues, a topic for each of them, and a function with what `bind` asks for. */
const deployApp = <A>(
  w: World,
  bind: (targets: {
    jobs: Aliyun.MNS.Queue;
    news: Aliyun.MNS.Topic;
  }) => Effect.Effect<A, never, Bindings>,
) =>
  w.deploy(
    Effect.gen(function* () {
      const targets = {
        jobs: yield* MNS.Queue("Jobs", jobs),
        news: yield* MNS.Topic("News", news),
      };
      // Their names start like those of the others.
      yield* MNS.Queue("Other", { queueName: "jobs-other" });
      yield* MNS.Topic("OtherNews", { topicName: "news-other" });
      yield* FC.Function(
        "App",
        Effect.gen(function* () {
          yield* bind(targets);
          return { ...nodeFunction, functionName: "app" };
        }).pipe(Effect.provide(MNS.bindings)) as never,
      );
    }),
  );
/** Every operation on one queue and one topic, whose names end in `suffix`. */
const attemptsOn = (w: World, suffix = ""): Record<string, Attempt> => {
  const queue = { queueName: "jobs" + suffix };
  const NextVisibleTime = Date.now() + 60_000;
  const row = w.cloud.services.queues.get(queue.queueName);
  row.messages.push({ ReceiptHandle: "probe", NextVisibleTime });
  return {
    BatchSendMessage: Effect.flatMap(MNS.BatchSendMessage(queue), (send) => send([{ body: "a" }])),
    DeleteMessage: Effect.flatMap(MNS.DeleteMessage(queue), (remove) =>
      remove({ receiptHandle: "probe" }),
    ),
    PublishMessage: Effect.flatMap(MNS.PublishMessage({ topicName: "news" + suffix }), (publish) =>
      publish({ body: "a" }),
    ),
    ReceiveMessage: Effect.flatMap(MNS.ReceiveMessage(queue), (receive) => receive()),
    SendMessage: Effect.flatMap(MNS.SendMessage(queue), (send) => send({ body: "a" })),
  };
};
/** A binding allows its own operations, on its own target, until a policy refuses them. */
const deployed = (
  bind: Parameters<typeof deployApp>[1],
  { action, names }: { action: string; names: string[] },
) =>
  inCloud(async (w) => {
    await deployApp(w, bind);
    const target = action === "PublishMessage" ? "topics/news" : "queues/jobs";
    expect(w.grantsOf("app")).toEqual([
      {
        Effect: "Allow",
        Action: ["mns:" + action],
        Resource: [`acs:mns:cn-hongkong:123456:/${target}/messages`],
      },
    ]);
    expect(await w.permittedIn("app", attemptsOn(w))).toEqual(names);
    expect(await w.permittedIn("app", attemptsOn(w, "-other"))).toEqual([]);
    w.refuseTo("app", "mns:" + action);
    expect(await w.permittedIn("app", attemptsOn(w))).toEqual([]);
  });
/** Run with the account's own key against a queue, and a topic that feeds another queue. */
const asAccount = <A>(
  program: Effect.Effect<A, unknown, Bindings>,
  check: (result: A, w: World) => void | Promise<void>,
  prepare: (w: World) => void = () => {},
) =>
  inCloud(async (w) => {
    await w.deploy(
      Effect.gen(function* () {
        yield* MNS.Queue("Jobs", { ...jobs, visibilityTimeout: 60 });
        const topic = yield* MNS.Topic("News", news);
        const inbox = yield* MNS.Queue("Inbox", { queueName: "inbox" });
        yield* MNS.Subscription("Fan", {
          topicName: topic.topicName,
          subscriptionName: "fan",
          endpoint: inbox.endpoint,
          filterTag: "urgent",
          notifyContentFormat: "SIMPLIFIED",
        });
      }),
    );
    w.cloud.hosts.length = 0;
    prepare(w);
    await check(await w.runWith(w.accountEnvironment, program), w);
  });
/** What XML could change on its way: entities, quotes, line ends, and text that looks like either. */
const difficult = [
  "plain",
  "<a href=\"x\">&amp; 'b'</a>",
  "]]>&#13;&lt;",
  "one\r\ntwo\rthree\nfour\t",
  "  spaces  ",
  " ",
  "鑰匙 🔑 é",
  '{"n":1}',
  "007",
  "true",
];

describe("SendMessage", () => {
  it(
    "may send to its queue and nothing else",
    deployed((t) => MNS.SendMessage(t.jobs), {
      action: "SendMessage",
      names: ["BatchSendMessage", "SendMessage"],
    }),
  );
  it(
    "keeps every character of a message",
    asAccount(
      Effect.gen(function* () {
        const send = yield* MNS.SendMessage(jobs);
        const receive = yield* MNS.ReceiveMessage(jobs);
        return yield* Effect.forEach(difficult, (body) => Effect.all([send({ body }), receive()]));
      }),
      (sent) => {
        for (const [index, [message, received]] of sent.entries()) {
          const body = difficult[index];
          expect(message).toEqual({ messageId: expect.any(String), bodyMd5: md5(body) });
          expect(received).toMatchObject([{ ...message, body }]);
        }
      },
    ),
  );
  it(
    "takes 64 KB of quotes, and delays a message",
    asAccount(
      Effect.gen(function* () {
        const send = yield* MNS.SendMessage(jobs);
        const receive = yield* MNS.ReceiveMessage(jobs);
        const body = '"'.repeat(65_536);
        yield* send({ body });
        const [large] = yield* receive();
        yield* send({ body: "later", delaySeconds: 60 });
        return { same: large.body === body, later: yield* receive() };
      }),
      ({ same, later }) => {
        expect(same).toBe(true);
        expect(later).toEqual([]);
      },
    ),
  );
  it(
    "refuses text that XML cannot carry before it sends anything",
    asAccount(
      Effect.gen(function* () {
        const send = yield* MNS.SendMessage(jobs);
        return yield* Effect.forEach(["", "a\0b", "\u001b[0m", "\ud800", "\uffff"], (body) =>
          Effect.flip(send({ body })),
        );
      }),
      (errors, w) => {
        for (const error of errors) expect(error).toBeInstanceOf(Aliyun.AliyunValidationError);
        expect(w.cloud.hosts).toEqual([]);
      },
    ),
  );
  it(
    "uses the private endpoint for true alone",
    asAccount(
      Effect.forEach([undefined, false, "true", 1, true], (value) =>
        Effect.gen(function* () {
          const options = { internal: value as boolean };
          yield* (yield* MNS.SendMessage(jobs, options))({ body: "a" });
          yield* (yield* MNS.BatchSendMessage(jobs, options))([{ body: "a" }]);
          const [message] = yield* (yield* MNS.ReceiveMessage(jobs, options))();
          yield* (yield* MNS.DeleteMessage(jobs, options))(message);
          yield* (yield* MNS.PublishMessage(news, options))({ body: "a" });
        }),
      ),
      (_, w) => {
        const open = "123456.mns.cn-hongkong.aliyuncs.com";
        expect(w.cloud.hosts).toEqual([
          ...Array(4 * 5).fill(open),
          ...Array(5).fill("123456.mns.cn-hongkong-internal.aliyuncs.com"),
        ]);
      },
    ),
  );
  it(
    "says which queue is not there",
    asAccount(
      Effect.gen(function* () {
        const gone = yield* MNS.SendMessage({ queueName: "gone" });
        const wrong = yield* MNS.SendMessage({ queueName: "jobs/messages" });
        return [yield* Effect.flip(gone({ body: "a" })), yield* Effect.flip(wrong({ body: "a" }))];
      }),
      ([gone, wrong]) => {
        expect(gone).toBeInstanceOf(Aliyun.AliyunNotFoundError);
        expect(gone).toMatchObject({ code: "QueueNotExist" });
        expect(wrong).toBeInstanceOf(Aliyun.AliyunValidationError);
      },
    ),
  );
});

describe("BatchSendMessage", () => {
  it(
    "may send to its queue and nothing else",
    deployed((t) => MNS.BatchSendMessage(t.jobs), {
      action: "SendMessage",
      names: ["BatchSendMessage", "SendMessage"],
    }),
  );
  it(
    "reports each message, also when MNS does not take some of them",
    asAccount(
      Effect.gen(function* () {
        const send = yield* MNS.BatchSendMessage(jobs);
        return yield* send(difficult.map((body) => ({ body })));
      }),
      (results, w) => {
        expect(results).toHaveLength(difficult.length);
        for (const [index, result] of results.entries())
          expect(result).toEqual(
            index === 1
              ? { errorCode: "MessageBodyTooLarge", errorMessage: "refused" }
              : { messageId: expect.any(String), bodyMd5: md5(difficult[index]) },
          );
        const { messages } = w.cloud.services.queues.get("jobs");
        const bodies = messages.map((m: { MessageBody: string }) => m.MessageBody);
        expect(bodies).toEqual(difficult.filter((_, index) => index !== 1));
        // The answer has status 500 then, and must not make the client send again.
        expect(w.count("BatchSendMessage")).toBe(1);
      },
      (w) => {
        w.cloud.services.settings.refusedMessages = { 1: "MessageBodyTooLarge" };
      },
    ),
  );
  it(
    "still fails when the whole request does",
    asAccount(
      Effect.gen(function* () {
        const send = yield* MNS.BatchSendMessage(jobs);
        const one = { body: "a" };
        return [
          yield* Effect.flip(send([one])),
          yield* Effect.flip(send([])),
          yield* Effect.flip(send(Array(17).fill(one))),
        ];
      }),
      ([broken, none, many], w) => {
        expect(broken).toMatchObject({ status: 500, code: "InternalError", uncertain: true });
        for (const error of [none, many])
          expect(error).toMatchObject({ message: "A batch has 1 to 16 messages" });
        expect(w.count("BatchSendMessage")).toBe(1);
      },
      (w) => {
        w.cloud.faults.set("BatchSendMessage", [{ status: 500, code: "InternalError" }]);
      },
    ),
  );
});

describe("ReceiveMessage", () => {
  it(
    "may receive from its queue and nothing else",
    deployed((t) => MNS.ReceiveMessage(t.jobs), {
      action: "ReceiveMessage",
      names: ["ReceiveMessage"],
    }),
  );
  it(
    "returns one message or many with their times, and nothing from an empty queue",
    asAccount(
      Effect.gen(function* () {
        const send = yield* MNS.BatchSendMessage(jobs);
        const receive = yield* MNS.ReceiveMessage(jobs);
        const empty = yield* receive({ waitSeconds: 1 });
        yield* send(["one", "two", "three"].map((body) => ({ body })));
        const [first] = yield* receive();
        const rest = yield* receive({ maxMessages: 16, waitSeconds: 30 });
        return { empty, first, rest, none: yield* receive({ maxMessages: 16 }) };
      }),
      ({ empty, first, rest, none }) => {
        expect([empty, none]).toEqual([[], []]);
        expect(first).toEqual({
          messageId: expect.any(String),
          body: "one",
          bodyMd5: md5("one"),
          receiptHandle: expect.stringMatching(/=$/),
          enqueueTime: expect.any(Date),
          nextVisibleTime: expect.any(Date),
          firstDequeueTime: expect.any(Date),
          dequeueCount: 1,
        });
        const hidden = first.nextVisibleTime.getTime() - first.firstDequeueTime.getTime();
        expect(hidden).toBe(60_000);
        expect(rest.map((message) => message.body)).toEqual(["two", "three"]);
      },
    ),
  );
  describe.each([
    ["ReceiveMessage", 1],
    ["BatchReceiveMessage", 2],
  ])("%s", (operation, maxMessages) => {
    const busy = { _tag: "AliyunThrottledError", status: 503, code: "Throttling" };
    const receiveOnce = Effect.gen(function* () {
      return yield* (yield* MNS.ReceiveMessage(jobs))({ maxMessages });
    });
    const sendAll = Effect.gen(function* () {
      const send = yield* MNS.BatchSendMessage(jobs);
      yield* send(["one", "two", "three", "four"].map((body) => ({ body })));
    });
    const hidden = (w: World) =>
      w.cloud.services.queues
        .get("jobs")
        .messages.filter((row: { NextVisibleTime: number }) => row.NextVisibleTime > Date.now())
        .length;
    it.each<[string, Fault, object, number]>([
      ["was lost", lost, { code: "InternalError", status: 500 }, maxMessages],
      ["cannot be read", "garbled", { code: "MalformedResponse" }, maxMessages],
      ["never came", "disconnect", { code: "TransportError", status: 0 }, 0],
      ["came from a gateway", { status: 503, code: "ServiceUnavailable" }, { status: 503 }, 0],
      // A server that fails by saying that it is too busy may still have hidden the messages.
      ["is a busy server", { ...lost, status: 503, code: "Throttling" }, busy, maxMessages],
      ["is a busy gateway", { status: 503, code: "Throttling" }, busy, 0],
      ["is another busy one", { status: 503, code: "QpsLimitExceeded" }, { status: 503 }, 0],
      ["came too late", { status: 408, code: "RequestTimeout" }, { status: 408 }, 0],
    ])("is not repeated when its answer %s", (_, fault, problem, taken) =>
      asAccount(
        Effect.andThen(sendAll, Effect.all([Effect.flip(receiveOnce), receiveOnce])),
        ([error, next], w) => {
          expect(error).toMatchObject({ ...problem, uncertain: true });
          // One request each, so no more messages are hidden than one answer can hold.
          expect(w.count(operation)).toBe(2);
          expect(next).toHaveLength(maxMessages);
          expect(hidden(w)).toBe(taken + maxMessages);
        },
        (w) => void w.cloud.faults.set(operation, [fault]),
      )(),
    );
    it(
      "is not repeated when nothing comes in time",
      asAccount(
        Effect.gen(function* () {
          const requests: string[] = [];
          const silent = HttpClient.make(({ url }) => {
            requests.push(new URL(url).pathname);
            return Effect.never;
          });
          const fiber = yield* Effect.forkChild(
            Effect.flip(receiveOnce).pipe(Effect.provideService(HttpClient.HttpClient, silent)),
          );
          yield* TestClock.adjust("10 minutes");
          return { error: yield* Fiber.join(fiber), requests };
        }).pipe(Effect.provide(TestClock.layer())),
        ({ error, requests }) => {
          expect(error).toBeInstanceOf(Aliyun.AliyunTimeoutError);
          expect(error).toMatchObject({ uncertain: true });
          expect(requests).toEqual(["/queues/jobs/messages"]);
        },
      ),
    );
    it(
      "is repeated when it came too fast, since it took no message",
      asAccount(
        Effect.andThen(sendAll, receiveOnce),
        (received, w) => {
          expect(received).toHaveLength(maxMessages);
          expect(w.count(operation)).toBe(3);
          expect(hidden(w)).toBe(maxMessages);
        },
        (w) => {
          const refusal = { status: 403, code: "QpsLimitExceeded" };
          w.cloud.faults.set(operation, [refusal, refusal]);
        },
      ),
    );
  });
  it(
    "does not take a missing queue for an empty one, or numbers MNS does not have",
    asAccount(
      Effect.gen(function* () {
        const gone = yield* MNS.ReceiveMessage({ queueName: "gone" });
        const receive = yield* MNS.ReceiveMessage(jobs);
        return [
          yield* Effect.flip(gone()),
          yield* Effect.flip(receive({ maxMessages: 17 })),
          yield* Effect.flip(receive({ waitSeconds: 31 })),
        ];
      }),
      ([gone, many, long]) => {
        expect(gone).toMatchObject({ code: "QueueNotExist" });
        expect(many).toMatchObject({ message: "maxMessages must be between 1 and 16" });
        expect(long).toMatchObject({ message: "waitSeconds must be between 0 and 30" });
      },
    ),
  );
});

describe("DeleteMessage", () => {
  it(
    "may delete from its queue and nothing else",
    deployed((t) => MNS.DeleteMessage(t.jobs), {
      action: "DeleteMessage",
      names: ["DeleteMessage"],
    }),
  );
  it(
    "deletes by the handle as it was received, once",
    asAccount(
      Effect.gen(function* () {
        yield* (yield* MNS.SendMessage(jobs))({ body: "one" });
        const [{ receiptHandle }] = yield* (yield* MNS.ReceiveMessage(jobs))();
        const remove = yield* MNS.DeleteMessage(jobs);
        yield* remove({ receiptHandle });
        return yield* Effect.flip(remove({ receiptHandle }));
      }),
      (again, w) => {
        expect(w.cloud.services.queues.get("jobs").messages).toEqual([]);
        expect(again).toMatchObject({ status: 400, code: "ReceiptHandleError" });
      },
    ),
  );
});

describe("PublishMessage", () => {
  it(
    "may publish to its topic and nothing else",
    deployed((t) => MNS.PublishMessage(t.news), {
      action: "PublishMessage",
      names: ["PublishMessage"],
    }),
  );
  it(
    "reaches the queues that subscribed to the tag",
    asAccount(
      Effect.gen(function* () {
        const publish = yield* MNS.PublishMessage(news);
        yield* publish({ body: "quiet" });
        const sent = yield* publish({ body: "<loud> & clear", messageTag: "urgent" });
        const received = yield* (yield* MNS.ReceiveMessage({ queueName: "inbox" }))({
          maxMessages: 16,
        });
        const invalid = yield* Effect.flip(publish({ body: "a", messageTag: "a".repeat(17) }));
        return { sent, received, invalid };
      }),
      ({ sent, received, invalid }) => {
        expect(sent).toEqual({ messageId: expect.any(String), bodyMd5: md5("<loud> & clear") });
        expect(received.map((message) => message.body)).toEqual(["<loud> & clear"]);
        expect(invalid).toBeInstanceOf(Aliyun.AliyunValidationError);
      },
    ),
  );
});
