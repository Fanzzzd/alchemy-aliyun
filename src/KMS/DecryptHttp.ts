import { Effect, Layer } from "effect";
import { z } from "zod";
import * as AliyunBindings from "../AliyunBindings.js";
import { invalid, type AliyunError } from "../Errors.js";
import {
  bytesSchema,
  contextOf,
  identifyKey,
  isSameKey,
  keyArn,
  keyLabel,
  locateKey,
  type KeyTarget,
} from "./api.js";
import { Decrypt, type DecryptRequest, type DecryptResult } from "./Decrypt.js";

const TAG = "Aliyun.KMS.Decrypt";
const schema = z.object({ KeyId: z.string(), KeyVersionId: z.string(), Plaintext: bytesSchema });
export const DecryptHttp = Layer.effect(
  Decrypt,
  Effect.gen(function* () {
    const bind = yield* AliyunBindings.Bind;
    return Effect.fn(function* (key: KeyTarget) {
      const label = keyLabel(key);
      const target = yield* locateKey(key);
      const bound = yield* identifyKey(key);
      const resolve = yield* AliyunBindings.makeClientResolver;
      if (!globalThis.__ALCHEMY_RUNTIME__)
        yield* bind`${TAG}(${label})`({
          policyStatements: [{ Effect: "Allow", Action: ["kms:Decrypt"], Resource: [keyArn(key)] }],
        });
      return ({
        ciphertextBlob,
        encryptionContext,
      }: DecryptRequest): Effect.Effect<DecryptResult, AliyunError> =>
        Effect.gen(function* () {
          const { region } = yield* target;
          const keyId = yield* bound;
          const c = yield* resolve(region);
          const row = yield* c.rpc(
            "kms",
            "Decrypt",
            { CiphertextBlob: ciphertextBlob, EncryptionContext: contextOf(encryptionContext) },
            schema,
          );
          // The data names its key, and the request cannot. RAM only checks that the role may
          // use that key, which another binding or policy can allow.
          if (!isSameKey(row.KeyId, keyId))
            return yield* invalid(
              `KMS decrypted this data with key ${row.KeyId}, but this binding is for key ${keyId}`,
            );
          return { plaintext: row.Plaintext, keyVersionId: row.KeyVersionId };
        }).pipe(Effect.withSpan(`${TAG}(${label})`));
    });
  }),
);
