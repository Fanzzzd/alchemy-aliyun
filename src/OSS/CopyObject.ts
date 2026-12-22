import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { BucketTarget } from "./BindingHttp.js";
import type { ObjectSettings } from "./object.js";

export interface CopyObjectRequest {
  /** Key in the source bucket. */
  sourceKey: string;
  sourceVersionId?: string;
  /** Key in the destination bucket. */
  key: string;
  /** Store these settings instead of the ones the source object has. */
  replaceSettings?: ObjectSettings;
  /** Fail with `AliyunConflictError` when the key exists. @default false */
  forbidOverwrite?: boolean;
}
export interface CopyObjectResult {
  etag: string;
  lastModified: string;
}

/**
 * Copy objects between two buckets of one region without downloading them. It
 * grants `oss:GetObject` on the source's objects and `oss:PutObject` on the
 * destination's objects, and nothing in the other direction.
 *
 * ```ts
 * const publish = yield* Aliyun.OSS.CopyObject(drafts, published);
 * yield* publish({ sourceKey: "post.html", key: "post.html" });
 * ```
 */
export interface CopyObject extends Binding.Service<
  CopyObject,
  "Aliyun.OSS.CopyObject",
  (
    source: BucketTarget,
    destination: BucketTarget,
  ) => Effect.Effect<(request: CopyObjectRequest) => Effect.Effect<CopyObjectResult, AliyunError>>
> {}
export const CopyObject = Binding.Service<CopyObject>("Aliyun.OSS.CopyObject");
