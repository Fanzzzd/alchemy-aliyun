import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { BucketTarget, VersionedOption } from "./BindingHttp.js";

export interface PresignGetObjectRequest {
  key: string;
  /** Link to this version instead of the current one. It needs the `versioned` option. */
  versionId?: string;
  /** Seconds the URL stays valid, 1 to 604800. @default 900 */
  expiresIn?: number;
  /** `Content-Type` OSS answers with. */
  responseContentType?: string;
  /** `Content-Disposition` OSS answers with, e.g. `attachment; filename="report.pdf"`. */
  responseContentDisposition?: string;
}
export type PresignGetObjectOptions = VersionedOption;

/**
 * Create download URLs that work without credentials. It grants
 * `oss:GetObject` on the bucket's objects, because a URL can do only what its
 * signer may do. `{ versioned: true }` adds `oss:GetObjectVersion`. Signing
 * sends no request.
 *
 * A URL signed with STS credentials stops working when they expire, even if
 * `expiresIn` is longer. Function Compute and an assumed role use STS.
 *
 * ```ts
 * const presign = yield* Aliyun.OSS.PresignGetObject(bucket);
 * const url = yield* presign({ key: "report.pdf", expiresIn: 300 });
 * ```
 */
export interface PresignGetObject extends Binding.Service<
  PresignGetObject,
  "Aliyun.OSS.PresignGetObject",
  (
    bucket: BucketTarget,
    options?: PresignGetObjectOptions,
  ) => Effect.Effect<(request: PresignGetObjectRequest) => Effect.Effect<string, AliyunError>>
> {}
export const PresignGetObject = Binding.Service<PresignGetObject>("Aliyun.OSS.PresignGetObject");
