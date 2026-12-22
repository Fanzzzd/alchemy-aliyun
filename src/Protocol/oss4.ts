import { Redacted } from "effect";
import { endpointHost } from "../Region.js";
import {
  canonicalHeaders,
  hmac,
  normalize,
  pathOf,
  queryOf,
  sha256,
  timestamp,
  type Request,
} from "./common.js";
export interface OssRequest extends Request {
  bucket: string;
  key?: string;
  region: string;
  unsigned?: boolean;
  internal?: boolean;
}
export function signOss4Request(r: OssRequest) {
  const date = timestamp(r.date).replace(/[-:]/g, ""),
    day = date.slice(0, 8);
  const hash = r.unsigned === false ? sha256(r.body ?? "") : "UNSIGNED-PAYLOAD";
  const headers: Record<string, string> = {
    ...normalize(r.headers),
    "x-oss-date": date,
    "x-oss-content-sha256": hash,
  };
  if (r.securityToken) headers["x-oss-security-token"] = Redacted.value(r.securityToken);
  const keys = Object.keys(headers).toSorted();
  const additional = keys
    .filter((k) => !k.startsWith("x-oss-") && k !== "content-type" && k !== "content-md5")
    .join(";");
  const path = "/" + pathOf(r.key ?? ""),
    query = queryOf(r.query, true);
  const resource = "/" + r.bucket + path;
  const canonicalRequest = [
    r.method,
    resource,
    query,
    canonicalHeaders(headers, keys),
    additional,
    hash,
  ].join("\n");
  const scope = day + "/" + r.region + "/oss/aliyun_v4_request";
  const algorithm = "OSS4-HMAC-SHA256";
  const stringToSign = [algorithm, date, scope, sha256(canonicalRequest)].join("\n");
  const signingKey = hmac(
    hmac(hmac(hmac("aliyun_v4" + Redacted.value(r.accessKeySecret), day), r.region), "oss"),
    "aliyun_v4_request",
  );
  const signature = hmac(signingKey, stringToSign).toString("hex");
  headers.authorization = `${algorithm} Credential=${r.accessKeyId}/${scope},${additional ? "AdditionalHeaders=" + additional + "," : ""}Signature=${signature}`;
  const url =
    (r.endpointOverride
      ? r.endpointOverride.replace(/\/$/, "") + resource
      : "https://" + endpointHost.oss(r.region, r.bucket, r.internal) + path) +
    (query ? "?" + query : "");
  return { url, headers, canonicalRequest, stringToSign, signature };
}
