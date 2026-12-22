import { Redacted } from "effect";
import { invalid } from "../Errors.js";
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
const algorithm = "OSS4-HMAC-SHA256";
const scopeOf = (day: string, region: string) => day + "/" + region + "/oss/aliyun_v4_request";
const defaultSigned = (name: string) =>
  name.startsWith("x-oss-") || name === "content-type" || name === "content-md5";
function signatureOf(
  r: Pick<OssRequest, "region" | "accessKeySecret">,
  date: string,
  canonicalRequest: string,
) {
  const day = date.slice(0, 8);
  const stringToSign = [algorithm, date, scopeOf(day, r.region), sha256(canonicalRequest)].join(
    "\n",
  );
  const signingKey = hmac(
    hmac(hmac(hmac("aliyun_v4" + Redacted.value(r.accessKeySecret), day), r.region), "oss"),
    "aliyun_v4_request",
  );
  return { stringToSign, signature: hmac(signingKey, stringToSign).toString("hex") };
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
  const additional = keys.filter((k) => !defaultSigned(k)).join(";");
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
  const { stringToSign, signature } = signatureOf(r, date, canonicalRequest);
  headers.authorization = `${algorithm} Credential=${r.accessKeyId}/${scopeOf(day, r.region)},${additional ? "AdditionalHeaders=" + additional + "," : ""}Signature=${signature}`;
  const url =
    (r.endpointOverride
      ? r.endpointOverride.replace(/\/$/, "") + resource
      : "https://" + endpointHost.oss(r.region, r.bucket, r.internal) + path) +
    (query ? "?" + query : "");
  return { url, headers, canonicalRequest, stringToSign, signature };
}

/** The longest life OSS accepts for a V4 presigned URL: seven days. */
export const MAX_PRESIGN_SECONDS = 604800;
/** Input of {@link presignOss4Url}. */
export interface PresignOss4Request extends Omit<
  OssRequest,
  "date" | "body" | "unsigned" | "securityToken" | "key"
> {
  key: string;
  securityToken?: Redacted.Redacted<string>;
  /**
   * Seconds the URL stays valid, from 1 to 604800. A URL signed with an STS
   * token also stops working when the token expires.
   * @default 900
   */
  expiresIn?: number;
  /** Signing time. @default now */
  date?: Date;
  /**
   * Headers to sign besides `x-oss-*`, `content-type` and `content-md5`, which
   * are always signed when present in `headers`. Pass `[]` to leave `host` out.
   * @default ["host"]
   */
  additionalHeaders?: readonly string[];
}
/**
 * Sign an OSS request into its URL (V4 query signature), so whoever holds the
 * URL can send it without credentials. The caller of the URL must send every
 * header in the returned `headers` unchanged. Throws `AliyunValidationError`
 * for an `expiresIn` out of range, a query parameter the signature owns, or an
 * additional header without a value.
 */
export function presignOss4Url(r: PresignOss4Request) {
  const { expiresIn = 900, additionalHeaders = ["host"] } = r;
  if (!Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > MAX_PRESIGN_SECONDS)
    throw invalid(`expiresIn must be a whole number from 1 to ${MAX_PRESIGN_SECONDS} seconds`);
  const resource = "/" + r.bucket + "/" + pathOf(r.key);
  const origin = r.endpointOverride
    ? r.endpointOverride.replace(/\/$/, "")
    : "https://" + endpointHost.oss(r.region, r.bucket, r.internal);
  const supplied = normalize(r.headers);
  const values: Record<string, string> = { host: new URL(origin).host, ...supplied };
  const additional = [...new Set(additionalHeaders.map((name) => name.trim().toLowerCase()))]
    .filter((name) => !defaultSigned(name))
    .toSorted();
  const missing = additional.filter((name) => values[name] === undefined);
  if (missing.length) throw invalid("No value for signed header " + missing.join(", "));
  const signed = Object.keys(values)
    .filter((name) => defaultSigned(name) || additional.includes(name))
    .toSorted();
  const date = timestamp(r.date ?? new Date()).replace(/[-:]/g, "");
  const parameters = {
    "x-oss-signature-version": algorithm,
    "x-oss-credential": r.accessKeyId + "/" + scopeOf(date.slice(0, 8), r.region),
    "x-oss-date": date,
    "x-oss-expires": expiresIn,
    "x-oss-additional-headers": additional.length ? additional.join(";") : undefined,
    "x-oss-security-token": r.securityToken && Redacted.value(r.securityToken),
  };
  const reserved = [...Object.keys(parameters), "x-oss-signature"];
  const clash = Object.keys(r.query ?? {}).find((name) => reserved.includes(name.toLowerCase()));
  if (clash) throw invalid("The signature sets the query parameter " + clash);
  const query = queryOf({ ...r.query, ...parameters }, true);
  const canonicalRequest = [
    r.method,
    resource,
    query,
    canonicalHeaders(values, signed),
    additional.join(";"),
    "UNSIGNED-PAYLOAD",
  ].join("\n");
  const { stringToSign, signature } = signatureOf(r, date, canonicalRequest);
  return {
    url:
      origin +
      (r.endpointOverride ? resource : "/" + pathOf(r.key)) +
      "?" +
      query +
      "&x-oss-signature=" +
      signature,
    /** Signed headers the request must carry. `host` is left to the HTTP client. */
    headers: Object.fromEntries(
      signed.filter((name) => name !== "host").map((name) => [name, values[name]]),
    ),
    canonicalRequest,
    stringToSign,
    signature,
  };
}
