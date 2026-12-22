import * as Binding from "alchemy/Binding";
import type { Effect, Redacted } from "effect";
import type { AliyunError } from "../Errors.js";
import type { SecretTarget } from "./api.js";
import type { SecretDataType } from "./Secret.js";

export interface GetSecretValueRequest {
  /** `ACSPrevious` is the version before the current one. @default "ACSCurrent" */
  versionStage?: string;
  /** Read this version instead of a stage. */
  versionId?: string;
}
export interface SecretValue {
  secretData: Redacted.Redacted<string>;
  /** `binary` data is base64 encoded. */
  secretDataType: SecretDataType;
  versionId: string;
  versionStages: string[];
}
/**
 * Read a secret. It grants `kms:GetSecretValue` on that secret alone.
 *
 * ```ts
 * const password = yield* Aliyun.KMS.GetSecretValue(secret);
 * const { secretData } = yield* password();
 * ```
 *
 * A secret with an `encryptionKeyId` also needs `kms:Decrypt` on that key. Bind
 * {@link Decrypt} to the key as well.
 */
export interface GetSecretValue extends Binding.Service<
  GetSecretValue,
  "Aliyun.KMS.GetSecretValue",
  (
    secret: SecretTarget,
  ) => Effect.Effect<(request?: GetSecretValueRequest) => Effect.Effect<SecretValue, AliyunError>>
> {}
export const GetSecretValue = Binding.Service<GetSecretValue>("Aliyun.KMS.GetSecretValue");
