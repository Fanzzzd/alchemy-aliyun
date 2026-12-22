import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { BucketTarget } from "./BindingHttp.js";

export interface DeleteObjectRequest {
  key: string;
  /** Delete this version for good. Without it a versioned bucket keeps the data. */
  versionId?: string;
}

/**
 * Delete an object. It grants `oss:DeleteObject` on the bucket's objects.
 * Deleting a missing key succeeds.
 */
export interface DeleteObject extends Binding.Service<
  DeleteObject,
  "Aliyun.OSS.DeleteObject",
  (
    bucket: BucketTarget,
  ) => Effect.Effect<(request: DeleteObjectRequest) => Effect.Effect<void, AliyunError>>
> {}
export const DeleteObject = Binding.Service<DeleteObject>("Aliyun.OSS.DeleteObject");
