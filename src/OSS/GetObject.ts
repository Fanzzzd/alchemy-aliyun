import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { BucketTarget } from "./BindingHttp.js";
import type { ObjectInfo } from "./object.js";

export interface GetObjectRequest {
  key: string;
  /** Read an older version instead of the current one. */
  versionId?: string;
  /** Part of the object, as an HTTP range such as `bytes=0-1023`. */
  range?: string;
}
export interface GetObjectResult extends ObjectInfo {
  body: Uint8Array;
}

/**
 * Read objects of a bucket. It grants `oss:GetObject` on the bucket's objects
 * and `oss:ListObjects` on the bucket, because OSS answers a missing key with
 * 403 instead of 404 to a caller that may not list.
 *
 * ```ts
 * const getObject = yield* Aliyun.OSS.GetObject(bucket);
 * const { body } = yield* getObject({ key: "jobs/1.json" });
 * const job = JSON.parse(new TextDecoder().decode(body));
 * ```
 *
 * A missing key fails with `AliyunNotFoundError`.
 */
export interface GetObject extends Binding.Service<
  GetObject,
  "Aliyun.OSS.GetObject",
  (
    bucket: BucketTarget,
  ) => Effect.Effect<(request: GetObjectRequest) => Effect.Effect<GetObjectResult, AliyunError>>
> {}
export const GetObject = Binding.Service<GetObject>("Aliyun.OSS.GetObject");
