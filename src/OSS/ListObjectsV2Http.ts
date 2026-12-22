import { Effect, Layer } from "effect";
import { z } from "zod";
import { decode, many } from "../Protocol/xml.js";
import { unquote } from "./object.js";
import { makeBucketHttpBinding } from "./BindingHttp.js";
import { ListObjectsV2, type ListObjectsV2Request } from "./ListObjectsV2.js";

const schema = z.object({
  ListBucketResult: z.object({
    IsTruncated: z.stringbool(),
    NextContinuationToken: z.string().optional(),
    EncodingType: z.string().optional(),
    Contents: many(
      z.object({
        Key: z.string(),
        ETag: z.string(),
        Size: z.coerce.number(),
        LastModified: z.string(),
        StorageClass: z.string(),
      }),
    ),
    CommonPrefixes: many(z.object({ Prefix: z.string() })),
  }),
});
// XML cannot carry every character a key may hold, so OSS form-encodes them.
const fromForm = (value: string) => decodeURIComponent(value.replaceAll("+", " "));

export const ListObjectsV2Http = Layer.effect(
  ListObjectsV2,
  makeBucketHttpBinding({
    tag: "Aliyun.OSS.ListObjectsV2",
    grants: [{ action: "oss:ListObjects", on: "bucket" }],
    call: (c, bucket, request: ListObjectsV2Request | undefined) =>
      c
        .oss(bucket, "GET", {
          "list-type": 2,
          "encoding-type": "url",
          prefix: request?.prefix,
          delimiter: request?.delimiter,
          "max-keys": request?.maxKeys,
          "start-after": request?.startAfter,
          "continuation-token": request?.continuationToken,
        })
        .pipe(
          Effect.flatMap((r) => decode(schema, r.text, true)),
          Effect.map(({ ListBucketResult: page }) => {
            const text = page.EncodingType === "url" ? fromForm : (value: string) => value;
            return {
              contents: page.Contents.map((o) => ({
                key: text(o.Key),
                etag: unquote(o.ETag),
                size: o.Size,
                lastModified: o.LastModified,
                storageClass: o.StorageClass,
              })),
              commonPrefixes: page.CommonPrefixes.map((p) => text(p.Prefix)),
              isTruncated: page.IsTruncated,
              ...(page.NextContinuationToken
                ? { nextContinuationToken: page.NextContinuationToken }
                : {}),
            };
          }),
        ),
  }),
);
