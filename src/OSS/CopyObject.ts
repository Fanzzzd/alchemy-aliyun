import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { BucketTarget, VersionedOption } from "./BindingHttp.js";
import type { ObjectSettings } from "./object.js";

export interface CopyObjectRequest {
  /** Key in the source bucket. */
  sourceKey: string;
  /** Copy this version instead of the current one. It needs the `versioned` option. */
  sourceVersionId?: string;
  /** Key in the destination bucket. */
  key: string;
  /** Store these settings instead of the ones the source object has. */
  replaceSettings?: ObjectSettings;
  /** Fail with `AliyunConflictError` when the key exists. @default false */
  forbidOverwrite?: boolean;
}
export type CopyObjectOptions = VersionedOption;
export interface CopyObjectResult {
  etag: string;
  lastModified: string;
}

/**
 * Copy objects between two buckets of one region without downloading them. It
 * grants `oss:GetObject` on the source's objects and `oss:PutObject` on the
 * destination's objects, and nothing in the other direction. `{ versioned: true }`
 * adds `oss:GetObjectVersion` on the source's objects.
 *
 * OSS copies the tags of an object along with it. The binding grants no
 * permission on tags, so a source object with tags may need more on the role.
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
    options?: CopyObjectOptions,
  ) => Effect.Effect<(request: CopyObjectRequest) => Effect.Effect<CopyObjectResult, AliyunError>>
> {}
export const CopyObject = Binding.Service<CopyObject>("Aliyun.OSS.CopyObject");
