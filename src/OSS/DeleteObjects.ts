import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { BucketTarget } from "./BindingHttp.js";

export interface DeleteObjectsRequest {
  /** Any number of keys. They are deleted 1000 at a time. */
  keys: readonly string[];
}

/**
 * Delete many objects. It grants `oss:DeleteObject` on the bucket's objects and
 * fails when OSS does not confirm every key. Missing keys count as deleted.
 */
export interface DeleteObjects extends Binding.Service<
  DeleteObjects,
  "Aliyun.OSS.DeleteObjects",
  (
    bucket: BucketTarget,
  ) => Effect.Effect<(request: DeleteObjectsRequest) => Effect.Effect<void, AliyunError>>
> {}
export const DeleteObjects = Binding.Service<DeleteObjects>("Aliyun.OSS.DeleteObjects");
