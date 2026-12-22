import { createHmac } from "node:crypto";
import { Redacted } from "effect";
import { invalid } from "../Errors.js";
import { normalize, type Params, type Request } from "./common.js";

export interface MnsRequest extends Request {
  host: string;
  /** Path of the queue, topic, subscription or messages, e.g. `/queues/jobs/messages`. */
  path: string;
}
/**
 * The query as MNS signs it: as sent, without percent encoding. Every value the
 * API takes is a number, `true` or a receipt handle, so any other text is refused.
 */
function mnsQuery(query: Params = {}) {
  const pairs = Object.entries(query).flatMap(([name, value]) =>
    value === undefined ? [] : [`${name}=${value}`],
  );
  if (!pairs.every((pair) => /^\w+=[\w+/=.-]*$/.test(pair))) throw invalid("Invalid MNS query");
  return pairs.join("&");
}
/** Sign a Message Service request of API version 2015-06-06 with HMAC-SHA1. */
export function signMnsRequest(r: MnsRequest) {
  const headers: Record<string, string> = {
    ...normalize(r.headers),
    host: r.host,
    date: r.date.toUTCString(),
    "x-mns-version": "2015-06-06",
  };
  if (r.securityToken) headers["security-token"] = Redacted.value(r.securityToken);
  const query = mnsQuery(r.query);
  const stringToSign = [
    r.method,
    headers["content-md5"] ?? "",
    headers["content-type"] ?? "",
    headers.date,
    ...Object.keys(headers)
      .filter((name) => name.startsWith("x-mns-"))
      .toSorted()
      .map((name) => `${name}:${headers[name]}`),
    r.path + (query ? "?" + query : ""),
  ].join("\n");
  const signature = createHmac("sha1", Redacted.value(r.accessKeySecret))
    .update(stringToSign)
    .digest("base64");
  headers.authorization = `MNS ${r.accessKeyId}:${signature}`;
  return { headers, stringToSign, signature, path: r.path, query };
}
