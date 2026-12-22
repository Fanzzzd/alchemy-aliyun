import type { PutLogsRequest } from "./PutLogs.js";

const text = new TextEncoder();
const varint = (value: number) => {
  const bytes: number[] = [];
  let rest = value;
  for (; rest > 127; rest = Math.floor(rest / 128)) bytes.push((rest % 128) + 128);
  bytes.push(rest);
  return Uint8Array.from(bytes);
};
/** A protobuf field that has a length: text, or a message. */
const field = (number: number, value: string | Uint8Array): Uint8Array => {
  const bytes = typeof value === "string" ? text.encode(value) : value;
  return Buffer.concat([varint(number * 8 + 2), varint(bytes.length), bytes]);
};
const pairs = (number: number, values: Readonly<Record<string, string>>) =>
  Object.entries(values).map(([key, value]) =>
    field(number, Buffer.concat([field(1, key), field(2, value)])),
  );
/**
 * Encode a `LogGroup`, the protobuf message that Log Service takes:
 *
 * ```proto
 * message Log { required uint32 Time = 1; repeated Content Contents = 2; }
 * message LogGroup {
 *   repeated Log Logs = 1; optional string Topic = 3; optional string Source = 4;
 *   repeated LogTag LogTags = 6;
 * }
 * ```
 *
 * `Content` and `LogTag` both have a `Key = 1` and a `Value = 2`.
 */
export const encodeLogGroup = (
  { logs, topic, source, tags = {} }: PutLogsRequest,
  now: Date,
): Uint8Array =>
  Buffer.concat([
    ...logs.map(({ time = now, contents }) =>
      field(
        1,
        Buffer.concat([
          varint(1 * 8),
          varint(Math.floor(time.getTime() / 1000)),
          ...pairs(2, contents),
        ]),
      ),
    ),
    ...(topic === undefined ? [] : [field(3, topic)]),
    ...(source === undefined ? [] : [field(4, source)]),
    ...pairs(6, tags),
  ]);
