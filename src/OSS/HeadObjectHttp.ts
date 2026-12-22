import { Layer } from "effect";
import { headObject } from "./object.js";
import { makeBucketHttpBinding } from "./BindingHttp.js";
import { HeadObject, type HeadObjectRequest } from "./HeadObject.js";

export const HeadObjectHttp = Layer.effect(
  HeadObject,
  makeBucketHttpBinding({
    tag: "Aliyun.OSS.HeadObject",
    grants: [{ action: "oss:GetObject", on: "objects" }],
    optional: {
      versioned: [{ action: "oss:GetObjectVersion", on: "objects" }],
      includeListObjects: [{ action: "oss:ListObjects", on: "bucket" }],
    },
    call: (c, bucket, { key, versionId }: HeadObjectRequest) =>
      headObject(c, bucket, key, versionId),
  }),
);
