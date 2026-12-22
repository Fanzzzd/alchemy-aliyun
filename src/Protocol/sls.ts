import { createHash, createHmac } from "node:crypto";
import { Redacted } from "effect";
import { normalize, pathOf, queryOf, type Request } from "./common.js";

export interface SlsRequest extends Request {
  host: string;
  /** Path of the resource, e.g. `/logstores/app/logs`. */
  path: string;
  /** Size of the body before compression. @default the size of the body */
  rawSize?: number;
}
/** Sign a Simple Log Service request of API version 0.6.0 with HMAC-SHA1. */
export function signSlsRequest(r: SlsRequest) {
  const body = r.body === undefined ? undefined : Buffer.from(r.body);
  const headers: Record<string, string> = {
    ...normalize(r.headers),
    host: r.host,
    date: r.date.toUTCString(),
    "x-log-apiversion": "0.6.0",
    "x-log-signaturemethod": "hmac-sha1",
    "x-log-bodyrawsize": String(r.rawSize ?? body?.length ?? 0),
  };
  if (body) headers["content-md5"] = createHash("md5").update(body).digest("hex").toUpperCase();
  if (r.securityToken) headers["x-acs-security-token"] = Redacted.value(r.securityToken);
  // The signature covers the values before percent encoding.
  const signed = Object.entries(r.query ?? {})
    .filter(([, value]) => value !== undefined)
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`)
    .join("&");
  const stringToSign = [
    r.method,
    headers["content-md5"] ?? "",
    headers["content-type"] ?? "",
    headers.date,
    ...Object.keys(headers)
      .filter((name) => name.startsWith("x-log-") || name.startsWith("x-acs-"))
      .toSorted()
      .map((name) => `${name}:${headers[name]}`),
    r.path + (signed ? "?" + signed : ""),
  ].join("\n");
  const signature = createHmac("sha1", Redacted.value(r.accessKeySecret))
    .update(stringToSign)
    .digest("base64");
  headers.authorization = `LOG ${r.accessKeyId}:${signature}`;
  return { headers, stringToSign, signature, path: pathOf(r.path), query: queryOf(r.query) };
}
