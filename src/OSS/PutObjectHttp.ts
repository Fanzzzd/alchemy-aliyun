import { Layer } from "effect";
import { putObject } from "./object.js";
import { makeBucketHttpBinding } from "./BindingHttp.js";
import { PutObject, type PutObjectRequest } from "./PutObject.js";

export const PutObjectHttp = Layer.effect(
  PutObject,
  makeBucketHttpBinding({
    tag: "Aliyun.OSS.PutObject",
    grants: [{ action: "oss:PutObject", on: "objects" }],
    call: (c, bucket, request: PutObjectRequest) => putObject(c, bucket, request),
  }),
);
