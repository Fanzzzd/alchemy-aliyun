import * as Binding from "alchemy/Binding";
import type { Effect, Redacted } from "effect";
import type { AliyunError } from "../Errors.js";
import type { KeyTarget } from "./api.js";
import type { EncryptionContext } from "./Encrypt.js";

export interface GenerateDataKeyRequest {
  /** @default "AES_256" */
  keySpec?: "AES_256" | "AES_128";
  encryptionContext?: EncryptionContext;
}
export interface GenerateDataKeyResult {
  /** Encrypt with it, and then forget it. */
  plaintext: Redacted.Redacted<Uint8Array>;
  /** The same key, encrypted and base64 encoded. Keep it with the data. */
  ciphertextBlob: string;
  keyVersionId: string;
}
/**
 * Get a new key to encrypt data of any size with. It grants `kms:GenerateDataKey`
 * on the KMS key alone. {@link Decrypt} turns `ciphertextBlob` back into the key.
 *
 * ```ts
 * const generate = yield* Aliyun.KMS.GenerateDataKey(key);
 * const { plaintext, ciphertextBlob } = yield* generate();
 * ```
 */
export interface GenerateDataKey extends Binding.Service<
  GenerateDataKey,
  "Aliyun.KMS.GenerateDataKey",
  (
    key: KeyTarget,
  ) => Effect.Effect<
    (request?: GenerateDataKeyRequest) => Effect.Effect<GenerateDataKeyResult, AliyunError>
  >
> {}
export const GenerateDataKey = Binding.Service<GenerateDataKey>("Aliyun.KMS.GenerateDataKey");
