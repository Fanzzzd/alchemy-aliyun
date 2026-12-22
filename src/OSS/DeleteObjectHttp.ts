import { Effect, Layer } from "effect";
import { makeBucketHttpBinding } from "./BindingHttp.js";
import { DeleteObject, type DeleteObjectRequest } from "./DeleteObject.js";

export const DeleteObjectHttp = Layer.effect(
  DeleteObject,
  makeBucketHttpBinding({
    tag: "Aliyun.OSS.DeleteObject",
    grants: [{ action: "oss:DeleteObject", on: "objects" }],
    optional: { versioned: [{ action: "oss:DeleteObjectVersion", on: "objects" }] },
    call: (c, bucket, { key, versionId }: DeleteObjectRequest) =>
      c.oss(bucket, "DELETE", { versionId }, { key }).pipe(Effect.asVoid),
  }),
);
