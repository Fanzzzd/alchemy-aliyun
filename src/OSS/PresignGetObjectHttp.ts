import { Effect, Layer } from "effect";
import { makeBucketHttpBinding } from "./BindingHttp.js";
import { PresignGetObject, type PresignGetObjectRequest } from "./PresignGetObject.js";

export const PresignGetObjectHttp = Layer.effect(
  PresignGetObject,
  makeBucketHttpBinding({
    tag: "Aliyun.OSS.PresignGetObject",
    grants: [{ action: "oss:GetObject", on: "objects" }],
    optional: { versioned: [{ action: "oss:GetObjectVersion", on: "objects" }] },
    call: (c, bucket, request: PresignGetObjectRequest) =>
      c
        .presign({
          method: "GET",
          bucket,
          key: request.key,
          expiresIn: request.expiresIn,
          query: {
            versionId: request.versionId,
            "response-content-type": request.responseContentType,
            "response-content-disposition": request.responseContentDisposition,
          },
        })
        .pipe(Effect.map((r) => r.url)),
  }),
);
