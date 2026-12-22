import { Effect, Layer } from "effect";
import { z } from "zod";
import * as AliyunBindings from "../AliyunBindings.js";
import type { AliyunError } from "../Errors.js";
import { bytesSchema, contextOf, keyArn, keyLabel, locateKey, type KeyTarget } from "./api.js";
import { Decrypt, type DecryptRequest, type DecryptResult } from "./Decrypt.js";

const TAG = "Aliyun.KMS.Decrypt";
const schema = z.object({ Plaintext: bytesSchema, KeyVersionId: z.string() });
export const DecryptHttp = Layer.effect(
  Decrypt,
  Effect.gen(function* () {
    const bind = yield* AliyunBindings.Bind;
    return Effect.fn(function* (key: KeyTarget) {
      const label = keyLabel(key);
      const target = yield* locateKey(key);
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
          // The data names its key, so the request does not. RAM checks that it is this one.
          const { region } = yield* target;
          const c = yield* resolve(region);
          const row = yield* c.rpc(
            "kms",
            "Decrypt",
            { CiphertextBlob: ciphertextBlob, EncryptionContext: contextOf(encryptionContext) },
            schema,
          );
          return { plaintext: row.Plaintext, keyVersionId: row.KeyVersionId };
        }).pipe(Effect.withSpan(`${TAG}(${label})`));
    });
  }),
);
