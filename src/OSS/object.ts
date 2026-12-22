import { Effect } from "effect";
import { checked, invalid } from "../Errors.js";
import type { Client } from "../Protocol/client.js";

/** Settings stored with an object. */
export interface ObjectSettings {
  /** @default "application/octet-stream" */
  contentType?: string;
  cacheControl?: string;
  contentDisposition?: string;
  contentEncoding?: string;
  /** User metadata. OSS sends it as `x-oss-meta-*` headers and lowercases the names. */
  metadata?: Record<string, string>;
}
/** What OSS reports about an object. */
export interface ObjectInfo {
  key: string;
  /** Without the quotes OSS wraps it in. */
  etag: string;
  /** Size in bytes. */
  contentLength: number;
  contentType?: string;
  cacheControl?: string;
  contentDisposition?: string;
  contentEncoding?: string;
  lastModified?: string;
  /** Set when the bucket keeps versions. */
  versionId?: string;
  metadata: Record<string, string>;
}
const META = "x-oss-meta-";
const headerNames = {
  contentType: "content-type",
  cacheControl: "cache-control",
  contentDisposition: "content-disposition",
  contentEncoding: "content-encoding",
} as const;
export const unquote = (etag: string | undefined) => (etag ?? "").replace(/^"|"$/g, "");

/** The request headers that store `settings`. */
export const settingHeaders = (settings: ObjectSettings) =>
  checked(() => {
    const headers: Record<string, string> = {};
    for (const [field, name] of Object.entries(headerNames)) {
      const value = settings[field as keyof typeof headerNames];
      if (value !== undefined) headers[name] = value;
    }
    for (const [name, value] of Object.entries(settings.metadata ?? {})) {
      if (!/^[A-Za-z0-9-]+$/.test(name))
        throw invalid(`OSS metadata name ${JSON.stringify(name)} may hold letters, digits and "-"`);
      headers[META + name.toLowerCase()] = value;
    }
    for (const [name, value] of Object.entries(headers))
      if (!/^[\u0020-\u007e]*$/.test(value))
        throw invalid(`OSS header ${name} must be printable ASCII. Encode other characters first`);
    return headers;
  });
export function objectInfo(
  key: string,
  headers: Readonly<Record<string, string | undefined>>,
): ObjectInfo {
  const optional: Partial<ObjectInfo> = {};
  for (const [field, name] of Object.entries({
    ...headerNames,
    lastModified: "last-modified",
    versionId: "x-oss-version-id",
  } as const)) {
    const value = headers[name];
    if (value !== undefined) optional[field as "contentType"] = value;
  }
  return {
    key,
    etag: unquote(headers.etag),
    contentLength: Number(headers["content-length"] ?? 0),
    ...optional,
    metadata: Object.fromEntries(
      Object.entries(headers).flatMap(([name, value]) =>
        name.startsWith(META) && value !== undefined ? [[name.slice(META.length), value]] : [],
      ),
    ),
  };
}
/** Store one object. A create-only write is not repeated, since a retry could collide with itself. */
export const putObject = Effect.fn(function* (
  c: Client,
  bucket: string,
  request: ObjectSettings & {
    key: string;
    body: string | Uint8Array;
    forbidOverwrite?: boolean;
  },
) {
  const { "content-type": contentType, ...headers } = yield* settingHeaders(request);
  if (request.forbidOverwrite) headers["x-oss-forbid-overwrite"] = "true";
  const r = yield* c.oss(
    bucket,
    "PUT",
    {},
    { key: request.key, body: request.body, contentType, headers, retry: !request.forbidOverwrite },
  );
  const versionId = r.headers["x-oss-version-id"];
  return { etag: unquote(r.etag), ...(versionId ? { versionId } : {}) };
});
export const headObject = (c: Client, bucket: string, key: string, versionId?: string) =>
  c.oss(bucket, "HEAD", { versionId }, { key }).pipe(Effect.map((r) => objectInfo(key, r.headers)));
