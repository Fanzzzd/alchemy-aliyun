import { Effect, Layer } from "effect";
import { z } from "zod";
import * as AliyunBindings from "../AliyunBindings.js";
import type { AliyunError } from "../Errors.js";
import { contextOf, keyArn, keyLabel, locateKey, type KeyTarget } from "./api.js";
import { Encrypt, type EncryptRequest, type EncryptResult } from "./Encrypt.js";

const TAG = "Aliyun.KMS.Encrypt";
const schema = z.object({ CiphertextBlob: z.string(), KeyVersionId: z.string() });
export const EncryptHttp = Layer.effect(
  Encrypt,
  Effect.gen(function* () {
    const bind = yield* AliyunBindings.Bind;
    return Effect.fn(function* (key: KeyTarget) {
      const label = keyLabel(key);
      const target = yield* locateKey(key);
      const resolve = yield* AliyunBindings.makeClientResolver;
      if (!globalThis.__ALCHEMY_RUNTIME__)
        yield* bind`${TAG}(${label})`({
          policyStatements: [{ Effect: "Allow", Action: ["kms:Encrypt"], Resource: [keyArn(key)] }],
        });
      return ({
        plaintext,
        encryptionContext,
      }: EncryptRequest): Effect.Effect<EncryptResult, AliyunError> =>
        Effect.gen(function* () {
          const { keyId, region } = yield* target;
          const c = yield* resolve(region);
          const row = yield* c.rpc(
            "kms",
            "Encrypt",
            {
              KeyId: keyId,
              Plaintext: Buffer.from(plaintext).toString("base64"),
              EncryptionContext: contextOf(encryptionContext),
            },
            schema,
          );
          return { ciphertextBlob: row.CiphertextBlob, keyVersionId: row.KeyVersionId };
        }).pipe(Effect.withSpan(`${TAG}(${label})`));
    });
  }),
);
