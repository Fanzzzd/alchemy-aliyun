import { Effect, Layer } from "effect";
import { makeBucketHttpBinding } from "./BindingHttp.js";
import { PresignPutObject, type PresignPutObjectRequest } from "./PresignPutObject.js";

export const PresignPutObjectHttp = Layer.effect(
  PresignPutObject,
  makeBucketHttpBinding({
    tag: "Aliyun.OSS.PresignPutObject",
    grants: [{ action: "oss:PutObject", on: "objects" }],
    call: (c, bucket, { key, expiresIn, contentType }: PresignPutObjectRequest) =>
      c
        .presign({
          method: "PUT",
          bucket,
          key,
          expiresIn,
          headers: contentType === undefined ? {} : { "content-type": contentType },
        })
        .pipe(Effect.map((r) => r.url)),
  }),
);
