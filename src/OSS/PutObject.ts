import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { BucketTarget } from "./BindingHttp.js";
import type { ObjectSettings } from "./object.js";

export interface PutObjectRequest extends ObjectSettings {
  key: string;
  body: string | Uint8Array;
  /** Fail with `AliyunConflictError` when the key exists. @default false */
  forbidOverwrite?: boolean;
}
export interface PutObjectResult {
  etag: string;
  versionId?: string;
}

/**
 * Store objects in a bucket. It grants `oss:PutObject` on the bucket's objects.
 *
 * ```ts
 * const putObject = yield* Aliyun.OSS.PutObject(bucket);
 * yield* putObject({ key: "jobs/1.json", body: "{}", contentType: "application/json" });
 * ```
 */
export interface PutObject extends Binding.Service<
  PutObject,
  "Aliyun.OSS.PutObject",
  (
    bucket: BucketTarget,
  ) => Effect.Effect<(request: PutObjectRequest) => Effect.Effect<PutObjectResult, AliyunError>>
> {}
export const PutObject = Binding.Service<PutObject>("Aliyun.OSS.PutObject");
