// A second implementation of the signature algorithms and body formats, for checking what
// the package puts on the wire. It shares no code with src/Protocol on purpose, and
// it works on the raw request: whatever the client changed after signing shows.
//
//   ACS3-HMAC-SHA256: https://help.aliyun.com/en/sdk/product-overview/v3-request-structure-and-signature
//   OSS4-HMAC-SHA256: https://help.aliyun.com/en/oss/developer-reference/recommend-to-use-signature-version-4
//   MNS: https://help.aliyun.com/zh/mns/developer-reference/sign-api-requests
//   LOG: https://help.aliyun.com/zh/sls/developer-reference/request-signatures
//   LZ4 blocks: https://github.com/lz4/lz4/blob/dev/doc/lz4_Block_format.md
//   LogGroup: https://help.aliyun.com/zh/sls/developer-reference/data-encoding-method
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
 *   at?: number,
 * }} WireRequest `path` and `search` are still encoded, and `search` has no `?`. `at` is
 *   when the request arrived, in milliseconds. Without it that is now.
 * @typedef {{ secret: string, token?: string }} Signer
 */

/**
 * Check the ACS3 signature of an RPC or ROA request.
 * @template {Signer} S
 * @param {WireRequest} request
 * @param {(accessKeyId: string) => S | undefined} identify
 * @returns {{ signer: S } | { error: string }}
 */
export function verifyAcs3({ method, host, path, search, headers, body, at }, identify) {
  const authorization =
    /^ACS3-HMAC-SHA256 Credential=([^,]+),SignedHeaders=([^,]+),Signature=([0-9a-f]{64})$/.exec(
      String(headers.authorization),
    );
  if (!authorization) return { error: "Unsigned" };
  const [, accessKeyId, signedNames, signature] = authorization;
  if (headers["x-acs-content-sha256"] !== hash(body)) return { error: "PayloadMismatch" };
  const signer = identify(accessKeyId);
  if (!signer) return { error: "InvalidAccessKeyId.NotFound" };
  const age = (at ?? Date.now()) - Date.parse(String(headers["x-acs-date"]));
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
export function verifyOss4({ method, path, search, headers, body, at }, region, identify) {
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
  const signedAt = Date.parse(
    date.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, "$1-$2-$3T$4:$5:$6Z"),
  );
  const expires = Number(parameters.get("x-oss-expires"));
  if (presigned && !(expires >= 1 && expires <= 604800)) return { error: "InvalidExpires" };
  const age = (at ?? Date.now()) - signedAt;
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

/** @param {string} secret @param {string[]} lines */
const sha1 = (secret, lines) =>
  createHmac("sha1", secret).update(lines.join("\n"), "utf8").digest("base64");
/** The headers with a prefix as both signatures take them. */
const prefixed = (headers, ...prefixes) =>
  Object.keys(headers)
    .filter((name) => prefixes.some((prefix) => name.startsWith(prefix)))
    .toSorted()
    .map((name) => `${name}:${String(headers[name]).trim()}`);
/** What the two services with an HMAC-SHA1 signature check first. */
function callerOf(scheme, { headers, at }, token, identify) {
  const authorization = new RegExp(`^${scheme} ([^:]+):([\\w+/]{27}=)$`).exec(
    String(headers.authorization),
  );
  if (!authorization) return { error: "Unsigned" };
  const [, accessKeyId, signature] = authorization;
  const signer = identify(accessKeyId);
  if (!signer) return { error: "InvalidAccessKeyId" };
  if (token !== signer.token) return { error: "InvalidSecurityToken" };
  const date = String(headers.date);
  const age = (at ?? Date.now()) - Date.parse(date);
  if (new Date(date).toUTCString() !== date || !(Math.abs(age) <= 900_000))
    return { error: "RequestTimeTooSkewed" };
  return { signer, signature };
}
/**
 * Check the signature of a Message Service request, which covers the query as it was sent.
 * @template {Signer} S
 * @param {WireRequest} request
 * @param {(accessKeyId: string) => S | undefined} identify
 * @returns {{ signer: S } | { error: string }}
 */
export function verifyMns({ method, path, search, headers, body, at }, identify) {
  const { error, signer, signature } = callerOf(
    "MNS",
    { headers, at },
    headers["security-token"],
    identify,
  );
  if (error) return { error };
  const digest = createHash("md5").update(body).digest("base64");
  if (headers["content-md5"] && headers["content-md5"] !== digest)
    return { error: "InvalidDigest" };
  if (body.length > 0 !== (headers["content-type"] === "text/xml"))
    return { error: "InvalidContentType" };
  const expected = sha1(signer.secret, [
    method,
    String(headers["content-md5"] ?? ""),
    String(headers["content-type"] ?? ""),
    String(headers.date),
    ...prefixed(headers, "x-mns-"),
    path + (search && "?" + search),
  ]);
  return expected === signature ? { signer } : { error: "SignatureDoesNotMatch" };
}
/**
 * Check the signature of a Log Service request, which covers the decoded query, and the
 * headers that describe its body.
 * @template {Signer} S
 * @param {WireRequest} request
 * @param {(accessKeyId: string) => S | undefined} identify
 * @returns {{ signer: S } | { error: string }}
 */
export function verifySls({ method, path, search, headers, body, at }, identify) {
  const { error, signer, signature } = callerOf(
    "LOG",
    { headers, at },
    headers["x-acs-security-token"],
    identify,
  );
  if (error) return { error };
  if (headers["x-log-signaturemethod"] !== "hmac-sha1") return { error: "InvalidSignatureMethod" };
  const digest = body.length
    ? createHash("md5").update(body).digest("hex").toUpperCase()
    : undefined;
  if (headers["content-md5"] !== digest) return { error: "InvalidDigest" };
  if (body.length > 0 !== (headers["content-type"] !== undefined))
    return { error: "InvalidContentType" };
  const compression = headers["x-log-compresstype"];
  if (compression !== undefined && compression !== "lz4") return { error: "InvalidCompressType" };
  const rawSize = Number(headers["x-log-bodyrawsize"] ?? NaN);
  try {
    if (compression ? unpackLz4(body, rawSize).length !== rawSize : body.length !== rawSize)
      return { error: "InvalidBodyRawSize" };
  } catch {
    return { error: "PostBodyUncompressError" };
  }
  const parameters = [...new URLSearchParams(search)]
    .map(([name, value]) => `${name}=${value}`)
    .toSorted(byName)
    .join("&");
  const expected = sha1(signer.secret, [
    method,
    digest ?? "",
    String(headers["content-type"] ?? ""),
    String(headers.date),
    ...prefixed(headers, "x-log-", "x-acs-"),
    decodeURIComponent(path) + (parameters && "?" + parameters),
  ]);
  return expected === signature ? { signer } : { error: "SignatureDoesNotMatch" };
}

/**
 * Unpack one LZ4 block. It also holds the block to the rules for its end, which decoders
 * other than this one rely on.
 * @param {Uint8Array} block
 * @param {number} size How many bytes to expect.
 */
export function unpackLz4(block, size) {
  const out = Buffer.alloc(size);
  let at = 0,
    end = 0,
    lastMatch = 0;
  const next = () => {
    if (at >= block.length) throw new Error("The block ends early");
    return block[at++];
  };
  const length = (nibble) => {
    let total = nibble;
    if (nibble === 15)
      for (let byte = 255; byte === 255;) {
        byte = next();
        total += byte;
      }
    return total;
  };
  for (;;) {
    const token = next();
    const literals = length(token >> 4);
    if (at + literals > block.length || end + literals > size)
      throw new Error("Literals run over the end");
    out.set(block.subarray(at, at + literals), end);
    at += literals;
    end += literals;
    if (at === block.length) {
      if (token & 15) throw new Error("The last sequence has a match");
      if (end !== size) throw new Error("The block has another size");
      if (lastMatch && (literals < 5 || size - lastMatch < 12))
        throw new Error("The last match is too close to the end");
      return out;
    }
    const offset = next() | (next() << 8);
    const match = length(token & 15) + 4;
    if (!offset || offset > end) throw new Error("A match starts before the data");
    if (end + match > size) throw new Error("A match runs over the end");
    lastMatch = end;
    // Byte by byte, since a match may cover what it writes.
    for (const stop = end + match; end < stop; end++) out[end] = out[end - offset];
  }
}
/**
 * The fields of a protobuf message, by number and in order. Log Service uses numbers and
 * fields with a length.
 * @param {Uint8Array} bytes
 * @returns {[number, number | Buffer][]}
 */
function protobufFields(bytes) {
  const fields = [];
  let at = 0;
  const varint = () => {
    let value = 0;
    for (let shift = 1; ; shift *= 128) {
      if (at >= bytes.length || shift > 2 ** 35) throw new Error("Unreadable number");
      const byte = bytes[at++];
      value += (byte & 127) * shift;
      if (byte < 128) return value;
    }
  };
  while (at < bytes.length) {
    const tag = varint();
    if (tag % 8 === 0) fields.push([tag >> 3, varint()]);
    else if (tag % 8 === 2) {
      const length = varint();
      if (at + length > bytes.length) throw new Error("A field runs over the end");
      fields.push([tag >> 3, Buffer.from(bytes.subarray(at, at + length))]);
      at += length;
    } else throw new Error("Unknown wire type");
  }
  return fields;
}
/**
 * Read a `LogGroup`, and refuse anything its definition does not have.
 * @param {Uint8Array} bytes
 */
export function readLogGroup(bytes) {
  const text = (value) => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(value);
  const pair = (value) => {
    const [[a, name], [b, content], ...more] = protobufFields(value);
    if (a !== 1 || b !== 2 || more.length) throw new Error("Not a key and a value");
    return [text(name), text(content)];
  };
  const group = { logs: [], tags: [] };
  for (const [number, value] of protobufFields(bytes)) {
    if (number === 1) {
      const [[first, time], ...contents] = protobufFields(value);
      if (first !== 1 || typeof time !== "number" || contents.some(([n]) => n !== 2))
        throw new Error("Not a log");
      group.logs.push({ time, contents: contents.map(([, content]) => pair(content)) });
    } else if (number === 3) group.topic = text(value);
    else if (number === 4) group.source = text(value);
    else if (number === 6) group.tags.push(pair(value));
    else throw new Error("Unknown field " + number);
  }
  return group;
}
