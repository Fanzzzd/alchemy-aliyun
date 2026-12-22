import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { BucketTarget } from "./BindingHttp.js";

export interface PresignPutObjectRequest {
  key: string;
  /** Seconds the URL stays valid, 1 to 604800. @default 900 */
  expiresIn?: number;
  /**
   * Signed into the URL, so the upload must send exactly this `Content-Type`.
   * Without it an upload that sends any `Content-Type` is rejected.
   */
  contentType?: string;
}

/**
 * Create upload URLs that work without credentials. It grants `oss:PutObject`
 * on the bucket's objects. Signing sends no request. See
 * {@link PresignGetObject} for how long a URL lives.
 *
 * ```ts
 * const presign = yield* Aliyun.OSS.PresignPutObject(bucket);
 * const url = yield* presign({ key: "avatar.png", contentType: "image/png" });
 * // fetch(url, { method: "PUT", headers: { "content-type": "image/png" }, body })
 * ```
 */
export interface PresignPutObject extends Binding.Service<
  PresignPutObject,
  "Aliyun.OSS.PresignPutObject",
  (
    bucket: BucketTarget,
  ) => Effect.Effect<(request: PresignPutObjectRequest) => Effect.Effect<string, AliyunError>>
> {}
export const PresignPutObject = Binding.Service<PresignPutObject>("Aliyun.OSS.PresignPutObject");
