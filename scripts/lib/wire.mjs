// A second implementation of the two signature algorithms, for checking what the
// package puts on the wire. It shares no code with src/Protocol on purpose, and
// it works on the raw request: whatever the client changed after signing shows.
//
//   ACS3-HMAC-SHA256: https://help.aliyun.com/en/sdk/product-overview/v3-request-structure-and-signature
//   OSS4-HMAC-SHA256: https://help.aliyun.com/en/oss/developer-reference/recommend-to-use-signature-version-4
import { createHash, createHmac } from "node:crypto";

/** @param {string | Uint8Array} value */
const hash = (value) => createHash("sha256").update(value).digest("hex");
/** @param {string | Uint8Array} key @param {string} value */
const mac = (key, value) => createHmac("sha256", key).update(value).digest();
/** @param {string} pair */
const nameOf = (pair) => pair.split("=")[0];
/** @param {string} a @param {string} b */
const byName = (a, b) => (nameOf(a) < nameOf(b) ? -1 : 1);

/**
 * A request as it was sent.
 * @typedef {{
 *   method: string,
 *   host: string,
 *   path: string,
 *   search: string,
 *   headers: Record<string, string | string[] | undefined>,
 *   body: Uint8Array,
 * }} WireRequest `path` and `search` are still encoded, and `search` has no `?`.
 * @typedef {{ secret: string, token?: string }} Signer
 */

/**
 * Check the ACS3 signature of an RPC or ROA request.
 * @template {Signer} S
 * @param {WireRequest} request
 * @param {(accessKeyId: string) => S | undefined} identify
 * @returns {{ signer: S } | { error: string }}
 */
export function verifyAcs3({ method, host, path, search, headers, body }, identify) {
  const authorization =
    /^ACS3-HMAC-SHA256 Credential=([^,]+),SignedHeaders=([^,]+),Signature=([0-9a-f]{64})$/.exec(
      String(headers.authorization),
    );
  if (!authorization) return { error: "Unsigned" };
  const [, accessKeyId, signedNames, signature] = authorization;
  if (headers["x-acs-content-sha256"] !== hash(body)) return { error: "PayloadMismatch" };
  const signer = identify(accessKeyId);
  if (!signer) return { error: "InvalidAccessKeyId.NotFound" };
  const age = Date.now() - Date.parse(String(headers["x-acs-date"]));
  if (!(Math.abs(age) <= 900_000)) return { error: "InvalidTimeStamp.Expired" };
  if (!headers["x-acs-signature-nonce"]) return { error: "MissingNonce" };
  if (headers["x-acs-security-token"] !== signer.token) return { error: "InvalidSecurityToken" };
  // A header that is sent and not signed could be changed on the way.
  const names = Object.keys(headers)
    .filter((name) => name === "host" || name === "content-type" || name.startsWith("x-acs-"))
    .toSorted();
  if (names.join(";") !== signedNames) return { error: "UnsignedHeader" };
  const values = { ...headers, host };
  const canonical = [
    method,
    path,
    search.split("&").toSorted(byName).join("&"),
    ...names.map((name) => `${name}:${String(values[name]).trim()}`),
    "",
    signedNames,
    hash(body),
  ].join("\n");
  const expected = mac(signer.secret, "ACS3-HMAC-SHA256\n" + hash(canonical)).toString("hex");
  return expected === signature ? { signer } : { error: "SignatureDoesNotMatch" };
}

/**
 * Check the OSS V4 signature of a request, in its header or its URL. `path` is
 * `/<bucket>/<key>`, also when the bucket is in the host.
 * @template {Signer} S
 * @param {WireRequest} request
 * @param {string} region
 * @param {(accessKeyId: string) => S | undefined} identify
 * @returns {{ signer: S } | { error: string }}
 */
export function verifyOss4({ method, path, search, headers, body }, region, identify) {
  const pairs = search.split("&").filter(Boolean);
  const parameters = new Map(
    pairs.map((pair) => {
      const [name, value = ""] = pair.split("=");
      return [name, decodeURIComponent(value)];
    }),
  );
  const presigned = parameters.has("x-oss-signature");
  const authorization = String(headers.authorization ?? "");
  /** @param {string} name */
  const field = (name) => new RegExp(`${name}=([^,]+)`).exec(authorization)?.[1] ?? "";
  if (presigned ? authorization : !authorization.startsWith("OSS4-HMAC-SHA256 "))
    return { error: "Unsigned" };
  if (presigned && parameters.get("x-oss-signature-version") !== "OSS4-HMAC-SHA256")
    return { error: "InvalidSignatureVersion" };
  const credential = presigned ? (parameters.get("x-oss-credential") ?? "") : field("Credential");
  const [accessKeyId, day, place, product, terminator] = credential.split("/");
  if (place !== region || product !== "oss" || terminator !== "aliyun_v4_request")
    return { error: "InvalidCredentialScope" };
  const signer = identify(accessKeyId);
  if (!signer) return { error: "InvalidAccessKeyId" };
  const token = presigned
    ? parameters.get("x-oss-security-token")
    : headers["x-oss-security-token"];
  if (token !== signer.token) return { error: "InvalidSecurityToken" };

  const date = String(presigned ? parameters.get("x-oss-date") : headers["x-oss-date"]);
  const at = Date.parse(
    date.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"),
  );
  const expires = Number(parameters.get("x-oss-expires"));
  if (presigned && !(expires >= 1 && expires <= 604800)) return { error: "InvalidExpires" };
  const age = Date.now() - at;
  if (!date.startsWith(day) || !(presigned ? age <= expires * 1000 : Math.abs(age) <= 900_000))
    return { error: presigned ? "RequestExpired" : "RequestTimeTooSkewed" };

  const additional = (
    presigned ? (parameters.get("x-oss-additional-headers") ?? "") : field("AdditionalHeaders")
  )
    .split(";")
    .filter(Boolean);
  const signed = Object.keys(headers)
    .filter(
      (name) =>
        name.startsWith("x-oss-") ||
        ["content-type", "content-md5"].includes(name) ||
        additional.includes(name),
    )
    .toSorted();
  const query = pairs
    .filter((pair) => !pair.startsWith("x-oss-signature="))
    .map((pair) => (pair.endsWith("=") ? pair.slice(0, -1) : pair))
    .toSorted(byName)
    .join("&");
  const payload = presigned ? "UNSIGNED-PAYLOAD" : String(headers["x-oss-content-sha256"]);
  if (!presigned && payload !== "UNSIGNED-PAYLOAD" && payload !== hash(body))
    return { error: "PayloadMismatch" };
  const canonical = [
    method,
    path,
    query,
    ...signed.map((name) => `${name}:${String(headers[name]).trim()}`),
    "",
    additional.join(";"),
    payload,
  ].join("\n");
  const text = `OSS4-HMAC-SHA256\n${date}\n${day}/${region}/oss/aliyun_v4_request\n${hash(canonical)}`;
  /** @type {string | Buffer} */
  let key = "aliyun_v4" + signer.secret;
  for (const part of [day, region, "oss", "aliyun_v4_request"]) key = mac(key, part);
  const signature = presigned ? parameters.get("x-oss-signature") : field("Signature");
  return mac(key, text).toString("hex") === signature
    ? { signer }
    : { error: "SignatureDoesNotMatch" };
}
