import * as Binding from "alchemy/Binding";
import type { Effect, Redacted } from "effect";
import type { AliyunError } from "../Errors.js";
import type { SecretTarget } from "./api.js";
import type { SecretDataType } from "./Secret.js";

export interface PutSecretValueRequest {
  /** The new value, which becomes the current one. */
  secretData: string | Redacted.Redacted<string>;
  /** `binary` data is base64 encoded. @default "text" */
  secretDataType?: SecretDataType;
  /** Unique within the secret. The same ID makes a repeated request fail instead of adding a version. @default a random ID */
  versionId?: string;
}
export interface PutSecretValueResult {
  versionId: string;
}
/**
 * Write a new version of a secret, for example to rotate a password. It grants
 * `kms:PutSecretValue` on that secret alone, and no right to read it.
 *
 * ```ts
 * const rotate = yield* Aliyun.KMS.PutSecretValue(secret);
 * yield* rotate({ secretData: password });
 * ```
 *
 * The next deployment of the `Aliyun.KMS.Secret` writes the value of its props
 * back if it changes the secret. A secret with an `encryptionKeyId` also needs
 * `kms:GenerateDataKey` on that key. Bind {@link GenerateDataKey} to it as well.
 */
export interface PutSecretValue extends Binding.Service<
  PutSecretValue,
  "Aliyun.KMS.PutSecretValue",
  (
    secret: SecretTarget,
  ) => Effect.Effect<
    (request: PutSecretValueRequest) => Effect.Effect<PutSecretValueResult, AliyunError>
  >
> {}
export const PutSecretValue = Binding.Service<PutSecretValue>("Aliyun.KMS.PutSecretValue");
