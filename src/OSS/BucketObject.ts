import { Unowned } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { invalid } from "../Errors.js";
import { optional, provider, replacement } from "../Lifecycle.js";
import type { Client } from "../Protocol/client.js";
import { sha256 } from "../Protocol/common.js";
import type { AliyunRegion } from "../Region.js";
import { headObject, putObject, type ObjectSettings } from "./object.js";

export interface BucketObjectProps extends ObjectSettings {
  /** Bucket name. Changing it replaces the object. */
  bucket: string;
  /** Changing it replaces the object. */
  key: string;
  region?: AliyunRegion;
  body: string | Uint8Array;
}
export interface BucketObjectAttributes {
  bucket: string;
  key: string;
  region: string;
  etag: string;
  /** SHA-256 of the body in hexadecimal. The object carries it as metadata. */
  sha256: string;
  /** Size in bytes. */
  contentLength: number;
  contentType: string;
  cacheControl?: string;
  contentDisposition?: string;
  contentEncoding?: string;
  metadata: Record<string, string>;
}
/**
 * One object in a bucket, such as a config file or a static asset. The body is
 * uploaded again only when its SHA-256 or one of its settings changes.
 *
 * ```ts
 * yield* Aliyun.OSS.BucketObject("Robots", {
 *   bucket: bucket.bucketName,
 *   key: "robots.txt",
 *   body: "User-agent: *\nDisallow: /\n",
 *   contentType: "text/plain",
 * });
 * ```
 */
export type BucketObject = Resource<
  "Aliyun.OSS.BucketObject",
  BucketObjectProps,
  BucketObjectAttributes
>;
export const BucketObject = Resource<BucketObject>("Aliyun.OSS.BucketObject");

const DIGEST = "alchemy-sha256";
const DEFAULT_TYPE = "application/octet-stream";
const lowercased = (metadata: Record<string, string> = {}) =>
  Object.fromEntries(Object.entries(metadata).map(([name, value]) => [name.toLowerCase(), value]));
const settings = (p: BucketObjectProps) => ({
  contentType: p.contentType ?? DEFAULT_TYPE,
  cacheControl: p.cacheControl,
  contentDisposition: p.contentDisposition,
  contentEncoding: p.contentEncoding,
  metadata: lowercased(p.metadata),
});
const read = Effect.fn(function* (c: Client, bucket: string, key: string) {
  const live = yield* optional(headObject(c, bucket, key));
  if (!live) return;
  const { [DIGEST]: digest, ...metadata } = live.metadata;
  const attributes: BucketObjectAttributes = {
    bucket,
    key,
    region: c.region,
    etag: live.etag,
    // Whoever overwrote the object outside Alchemy did not store a digest.
    sha256: digest ?? "",
    contentLength: live.contentLength,
    contentType: live.contentType ?? DEFAULT_TYPE,
    metadata,
  };
  for (const field of ["cacheControl", "contentDisposition", "contentEncoding"] as const)
    if (live[field] !== undefined) attributes[field] = live[field];
  return attributes;
});
export const bucketObjectProvider = provider(BucketObject, (client) => ({
  stables: ["bucket", "key", "region"],
  diff: ({ olds, news, output }) =>
    Effect.gen(function* () {
      const diff = yield* replacement<BucketObjectProps>({ client, olds, news, output }, [
        "bucket",
        "key",
      ]);
      if (diff || !output || !isResolved<BucketObjectProps>(news)) return diff;
      const same = output.sha256 === sha256(news.body) && deepEqual(settings(olds), settings(news));
      return { action: same ? "noop" : "update" } as const;
    }),
  read: ({ olds, output }) =>
    Effect.gen(function* () {
      const target = output ?? olds;
      if (!target?.bucket || !target.key) return;
      const live = yield* read(yield* client(target.region), target.bucket, target.key);
      return live && !output ? Unowned(live) : live;
    }),
  reconcile: ({ news }) =>
    Effect.gen(function* () {
      const { bucket, key, region, body } = news;
      if (!key || key.startsWith("/") || Buffer.byteLength(key) > 1023)
        return yield* invalid("An OSS key has 1 to 1023 bytes and does not start with a slash");
      const { metadata, ...rest } = settings(news);
      if (Object.hasOwn(metadata, DIGEST))
        return yield* invalid(`OSS metadata name ${DIGEST} is reserved`);
      const c = yield* client(region);
      yield* putObject(c, bucket, {
        ...rest,
        key,
        body,
        metadata: { ...metadata, [DIGEST]: sha256(body) },
      });
      return (yield* read(c, bucket, key)) ?? (yield* invalid("OSS object missing after write"));
    }),
  delete: ({ output }) =>
    client(output.region).pipe(
      Effect.flatMap((c) => optional(c.oss(output.bucket, "DELETE", {}, { key: output.key }))),
      Effect.asVoid,
    ),
}));
