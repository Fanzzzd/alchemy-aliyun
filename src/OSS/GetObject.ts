import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { BucketTarget, ListingOption, VersionedOption } from "./BindingHttp.js";
import type { ObjectInfo } from "./object.js";

export interface GetObjectRequest {
  key: string;
  /** Read this version instead of the current one. It needs the `versioned` option. */
  versionId?: string;
  /** Part of the object, as an HTTP range such as `bytes=0-1023`. */
  range?: string;
}
export type GetObjectOptions = VersionedOption & ListingOption;
export interface GetObjectResult extends ObjectInfo {
  body: Uint8Array;
}

/**
 * Read objects of a bucket. It grants `oss:GetObject` on the bucket's objects,
 * and nothing else unless you ask for it:
 *
 * - `versioned` adds `oss:GetObjectVersion`, for requests with a `versionId`;
 * - `includeListObjects` adds `oss:ListObjects`, which turns a missing key into
 *   `AliyunNotFoundError` where OSS would hide it behind a 403.
 *
 * ```ts
 * const getObject = yield* Aliyun.OSS.GetObject(bucket);
 * const { body } = yield* getObject({ key: "jobs/1.json" });
 * const job = JSON.parse(new TextDecoder().decode(body));
 * ```
 *
 * ```ts
 * const getAny = yield* Aliyun.OSS.GetObject(bucket, { versioned: true });
 * const old = yield* getAny({ key: "jobs/1.json", versionId });
 * ```
 */
export interface GetObject extends Binding.Service<
  GetObject,
  "Aliyun.OSS.GetObject",
  (
    bucket: BucketTarget,
    options?: GetObjectOptions,
  ) => Effect.Effect<(request: GetObjectRequest) => Effect.Effect<GetObjectResult, AliyunError>>
> {}
export const GetObject = Binding.Service<GetObject>("Aliyun.OSS.GetObject");
