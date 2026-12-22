import { Effect, Layer } from "effect";
import { z } from "zod";
import * as AliyunBindings from "../AliyunBindings.js";
import type { AliyunError } from "../Errors.js";
import { bytesSchema, contextOf, keyArn, keyLabel, locateKey, type KeyTarget } from "./api.js";
import {
  GenerateDataKey,
  type GenerateDataKeyRequest,
  type GenerateDataKeyResult,
} from "./GenerateDataKey.js";

const TAG = "Aliyun.KMS.GenerateDataKey";
const schema = z.object({
  Plaintext: bytesSchema,
  CiphertextBlob: z.string(),
  KeyVersionId: z.string(),
});
export const GenerateDataKeyHttp = Layer.effect(
  GenerateDataKey,
  Effect.gen(function* () {
    const bind = yield* AliyunBindings.Bind;
    return Effect.fn(function* (key: KeyTarget) {
      const label = keyLabel(key);
      const target = yield* locateKey(key);
      const resolve = yield* AliyunBindings.makeClientResolver;
      if (!globalThis.__ALCHEMY_RUNTIME__)
        yield* bind`${TAG}(${label})`({
          policyStatements: [
            { Effect: "Allow", Action: ["kms:GenerateDataKey"], Resource: [keyArn(key)] },
          ],
        });
      return ({
        keySpec = "AES_256",
        encryptionContext,
      }: GenerateDataKeyRequest = {}): Effect.Effect<GenerateDataKeyResult, AliyunError> =>
        Effect.gen(function* () {
          const { keyId, region } = yield* target;
          const c = yield* resolve(region);
          const row = yield* c.rpc(
            "kms",
            "GenerateDataKey",
            { KeyId: keyId, KeySpec: keySpec, EncryptionContext: contextOf(encryptionContext) },
            schema,
          );
          return {
            plaintext: row.Plaintext,
            ciphertextBlob: row.CiphertextBlob,
            keyVersionId: row.KeyVersionId,
          };
        }).pipe(Effect.withSpan(`${TAG}(${label})`));
    });
  }),
);
