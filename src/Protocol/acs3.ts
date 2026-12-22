import { Redacted } from "effect";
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
export interface AcsRequest extends Request {
  host: string;
  action: string;
  version: string;
  nonce: string;
  path?: string;
}
export function signAcs3Request(r: AcsRequest) {
  const hash = sha256(r.body ?? "");
  const headers: Record<string, string> = {
    ...normalize(r.headers),
    host: r.host,
    "x-acs-action": r.action,
    "x-acs-version": r.version,
    "x-acs-date": timestamp(r.date),
    "x-acs-signature-nonce": r.nonce,
    "x-acs-content-sha256": hash,
  };
  if (r.securityToken) headers["x-acs-security-token"] = Redacted.value(r.securityToken);
  const keys = Object.keys(headers)
    .filter((k) => k === "host" || k === "content-type" || k.startsWith("x-acs-"))
    .toSorted();
  const path = pathOf(r.path ?? "/"),
    query = queryOf(r.query);
  const canonicalRequest = [
    r.method,
    path,
    query,
    canonicalHeaders(headers, keys),
    keys.join(";"),
    hash,
  ].join("\n");
  const algorithm = "ACS3-HMAC-SHA256";
  const stringToSign = algorithm + "\n" + sha256(canonicalRequest);
  const signature = hmac(Redacted.value(r.accessKeySecret), stringToSign).toString("hex");
  headers.authorization = `${algorithm} Credential=${r.accessKeyId},SignedHeaders=${keys.join(";")},Signature=${signature}`;
  return { headers, canonicalRequest, stringToSign, signature, path, query };
}
