import type { Input } from "alchemy/Input";
import { Effect } from "effect";
import { z } from "zod";
import { mnsArn } from "../Arn.js";
import { attribute, labelOf, mapInput } from "../BindingSupport.js";
import { invalid, type AliyunValidationError } from "../Errors.js";
import { element } from "../Protocol/xml.js";
import type { Queue } from "./Queue.js";
import type { Topic } from "./Topic.js";

/** A queue outside the stack, or one a running function knows by name. */
export interface QueueRef {
  queueName: string;
  /** @default the ambient region */
  region?: string;
  /** Its ACS resource name. Without it a grant covers this name in any region and account. */
  arn?: string;
}
/** What a queue binding works on. */
export type QueueTarget = Queue | QueueRef;
/** A topic outside the stack, or one a running function knows by name. */
export interface TopicRef {
  topicName: string;
  /** @default the ambient region */
  region?: string;
  /** Its ACS resource name. Without it a grant covers this name in any region and account. */
  arn?: string;
}
/** What a topic binding works on. */
export type TopicTarget = Topic | TopicRef;
/** Option of every Message Service binding. */
export interface EndpointOption {
  /**
   * Use the private endpoint of the region. Requests then cost no internet traffic,
   * but only reach it from a VPC in that region. @default false
   */
  internal?: boolean;
}

export const queueLabel = (queue: QueueTarget) =>
  labelOf<QueueRef>(queue, (ref) => ref.arn ?? ref.queueName);
export const topicLabel = (topic: TopicTarget) =>
  labelOf<TopicRef>(topic, (ref) => ref.arn ?? ref.topicName);
/** RAM checks messages on a resource below the queue or topic, not on the queue or topic. */
export const queueMessagesArn = (queue: QueueTarget): Input<string> =>
  mapInput<string, string>(
    queue.arn ?? mnsArn("*", "*", "/queues/" + String(queue.queueName)),
    (arn) => arn + "/messages",
  );
export const topicMessagesArn = (topic: TopicTarget): Input<string> =>
  mapInput<string, string>(
    topic.arn ?? mnsArn("*", "*", "/topics/" + String(topic.topicName)),
    (arn) => arn + "/messages",
  );
/** The path of the messages of a queue or topic, from a name that nobody checked yet. */
const messagesOf = (kind: "queue" | "topic", name: Effect.Effect<string, AliyunValidationError>) =>
  Effect.flatMap(name, (n) => Effect.as(checkName(kind, n), `/${kind}s/${n}/messages`));
/** Where the messages of a queue are, at request time. */
export const locateQueue = Effect.fn(function* (queue: QueueTarget) {
  const name = yield* attribute<string>(queue.queueName);
  const region = yield* attribute<string | undefined>(queue.region);
  return Effect.all({ path: messagesOf("queue", name), region });
});
/** Where the messages of a topic are, at request time. */
export const locateTopic = Effect.fn(function* (topic: TopicTarget) {
  const name = yield* attribute<string>(topic.topicName);
  const region = yield* attribute<string | undefined>(topic.region);
  return Effect.all({ path: messagesOf("topic", name), region });
});

const NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,254}$/;
export const checkName = (what: string, name: string) =>
  NAME.test(name)
    ? Effect.void
    : Effect.fail(
        invalid(`A ${what} name is 1 to 255 letters, digits or -, and does not start with -`),
      );
/** A request body. Elements without a value are left out. */
export const document = (root: string, children: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><${root} xmlns="http://mns.aliyuncs.com/doc/v1/">${children}</${root}>`;
export const elements = (values: Record<string, string | number | undefined>) =>
  Object.entries(values)
    .map(([name, value]) => element(name, value))
    .join("");
/** How MNS writes a boolean. */
export const flag = (value: boolean) => (value ? "True" : "False");
export const flagSchema = z
  .string()
  .regex(/^(?:true|false)$/i)
  .transform((text) => text.toLowerCase() === "true");
export const numberSchema = z.string().regex(/^\d+$/).transform(Number);
/** One message to a queue. */
export interface MessageEntry {
  /**
   * Text without control characters other than tab and line breaks. Encode anything
   * else, for example with base64. Queues and topics take up to 64 KB.
   */
  body: string;
  /** Seconds until it can be received, up to 604800. @default the `delaySeconds` of the queue */
  delaySeconds?: number;
}
export interface SentMessage {
  messageId: string;
  /** The MD5 of the body, in hexadecimal. */
  bodyMd5: string;
}
/** The elements of a message, or a failure if XML cannot carry its body. */
export const messageElements = (
  body: string,
  others: Record<string, string | number | undefined>,
) =>
  // oxlint-disable-next-line no-control-regex -- control characters are what this rejects
  /[\0-\x08\v\f\x0e-\x1f\ufffe\uffff]/.test(body) || !body || !body.isWellFormed()
    ? Effect.fail(
        invalid(
          "A message body needs text without control characters. Encode it, for example with base64",
        ),
      )
    : Effect.succeed(
        // A parser would read a carriage return as a line feed.
        element("MessageBody", body).replaceAll("\r", "&#13;") + elements(others),
      );
/** A message that MNS took. */
export const acceptedSchema = z
  .object({ MessageId: z.string(), MessageBodyMD5: z.string() })
  .transform((m): SentMessage => ({ messageId: m.MessageId, bodyMd5: m.MessageBodyMD5 }));
