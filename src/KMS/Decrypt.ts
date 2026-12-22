import * as Binding from "alchemy/Binding";
import type { Effect, Redacted } from "effect";
import type { AliyunError } from "../Errors.js";
import type { KeyTarget } from "./api.js";
import type { EncryptionContext } from "./Encrypt.js";

export interface DecryptRequest {
  /** What {@link Encrypt} or {@link GenerateDataKey} returned. */
  ciphertextBlob: string;
  /** The context the data was encrypted with. */
  encryptionContext?: EncryptionContext;
}
export interface DecryptResult {
  plaintext: Redacted.Redacted<Uint8Array>;
  keyVersionId: string;
}
/**
 * Decrypt what a key encrypted. It grants `kms:Decrypt` on that key alone. Data of
 * another key fails, also when the role may use that key for another reason. A key that
 * is given by its alias needs its `arn`.
 *
 * ```ts
 * const decrypt = yield* Aliyun.KMS.Decrypt(key);
 * const { plaintext } = yield* decrypt({ ciphertextBlob });
 * ```
 */
export interface Decrypt extends Binding.Service<
  Decrypt,
  "Aliyun.KMS.Decrypt",
  (
    key: KeyTarget,
  ) => Effect.Effect<(request: DecryptRequest) => Effect.Effect<DecryptResult, AliyunError>>
> {}
export const Decrypt = Binding.Service<Decrypt>("Aliyun.KMS.Decrypt");
