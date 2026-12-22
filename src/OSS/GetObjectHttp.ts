import { Effect, Layer } from "effect";
import { objectInfo } from "./object.js";
import { makeBucketHttpBinding } from "./BindingHttp.js";
import { GetObject, type GetObjectRequest } from "./GetObject.js";

export const GetObjectHttp = Layer.effect(
  GetObject,
  makeBucketHttpBinding({
    tag: "Aliyun.OSS.GetObject",
    grants: [{ action: "oss:GetObject", on: "objects" }],
    optional: {
      versioned: [{ action: "oss:GetObjectVersion", on: "objects" }],
      includeListObjects: [{ action: "oss:ListObjects", on: "bucket" }],
    },
    call: (c, bucket, { key, versionId, range }: GetObjectRequest) =>
      c.oss(bucket, "GET", { versionId }, { key, headers: range ? { range } : {} }).pipe(
        Effect.map((r) => ({
          ...objectInfo(key, r.headers),
          contentLength: r.bytes.length,
          body: r.bytes,
        })),
      ),
  }),
);
