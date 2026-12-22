import { Layer } from "effect";
import { makeBucketHttpBinding } from "./BindingHttp.js";
import { DeleteObjects, type DeleteObjectsRequest } from "./DeleteObjects.js";

export const DeleteObjectsHttp = Layer.effect(
  DeleteObjects,
  makeBucketHttpBinding({
    tag: "Aliyun.OSS.DeleteObjects",
    grants: [{ action: "oss:DeleteObject", on: "objects" }],
    call: (c, bucket, { keys }: DeleteObjectsRequest) => c.remove(bucket, keys),
  }),
);
