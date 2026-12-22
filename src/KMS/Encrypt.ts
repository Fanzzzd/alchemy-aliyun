import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { KeyTarget } from "./api.js";

/** Text that is not secret but belongs to the data. Decryption needs the same context again. */
export type EncryptionContext = Record<string, string>;
export interface EncryptRequest {
  /** At most 6 KB. Encrypt more data with a data key from {@link GenerateDataKey}. */
  plaintext: string | Uint8Array;
  encryptionContext?: EncryptionContext;
}
export interface EncryptResult {
  /** The encrypted data, base64 encoded. It names the key that decrypts it. */
  ciphertextBlob: string;
  keyVersionId: string;
}
/**
 * Encrypt a few bytes with a key. It grants `kms:Encrypt` on that key alone.
 *
 * ```ts
 * const encrypt = yield* Aliyun.KMS.Encrypt(key);
 * const { ciphertextBlob } = yield* encrypt({ plaintext: "card number" });
 * ```
 */
export interface Encrypt extends Binding.Service<
  Encrypt,
  "Aliyun.KMS.Encrypt",
  (
    key: KeyTarget,
  ) => Effect.Effect<(request: EncryptRequest) => Effect.Effect<EncryptResult, AliyunError>>
> {}
export const Encrypt = Binding.Service<Encrypt>("Aliyun.KMS.Encrypt");
