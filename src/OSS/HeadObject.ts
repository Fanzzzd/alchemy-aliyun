import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { BucketTarget, ListingOption, VersionedOption } from "./BindingHttp.js";
import type { ObjectInfo } from "./object.js";

export interface HeadObjectRequest {
  key: string;
  /** Describe this version instead of the current one. It needs the `versioned` option. */
  versionId?: string;
}
export type HeadObjectOptions = VersionedOption & ListingOption;

/**
 * Read an object's size, type and metadata without its body. It grants what
 * {@link GetObject} grants, and takes the same options.
 */
export interface HeadObject extends Binding.Service<
  HeadObject,
  "Aliyun.OSS.HeadObject",
  (
    bucket: BucketTarget,
    options?: HeadObjectOptions,
  ) => Effect.Effect<(request: HeadObjectRequest) => Effect.Effect<ObjectInfo, AliyunError>>
> {}
export const HeadObject = Binding.Service<HeadObject>("Aliyun.OSS.HeadObject");
