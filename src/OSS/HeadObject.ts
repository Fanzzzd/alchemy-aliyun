import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { BucketTarget } from "./BindingHttp.js";
import type { ObjectInfo } from "./object.js";

export interface HeadObjectRequest {
  key: string;
  versionId?: string;
}

/**
 * Read an object's size, type and metadata without its body. It grants what
 * {@link GetObject} grants. A missing key fails with `AliyunNotFoundError`.
 */
export interface HeadObject extends Binding.Service<
  HeadObject,
  "Aliyun.OSS.HeadObject",
  (
    bucket: BucketTarget,
  ) => Effect.Effect<(request: HeadObjectRequest) => Effect.Effect<ObjectInfo, AliyunError>>
> {}
export const HeadObject = Binding.Service<HeadObject>("Aliyun.OSS.HeadObject");
