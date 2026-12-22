import { randomUUID } from "node:crypto";
import { Effect, Layer, Redacted } from "effect";
import { z } from "zod";
import * as AliyunBindings from "../AliyunBindings.js";
import type { AliyunError } from "../Errors.js";
import {
  hasOwnKey,
  locateSecret,
  secretArn,
  secretKeyArn,
  secretLabel,
  type SecretTarget,
} from "./api.js";
import {
  PutSecretValue,
  type PutSecretValueRequest,
  type PutSecretValueResult,
} from "./PutSecretValue.js";

const TAG = "Aliyun.KMS.PutSecretValue";
const schema = z.object({ VersionId: z.string() });
export const PutSecretValueHttp = Layer.effect(
  PutSecretValue,
  Effect.gen(function* () {
    const bind = yield* AliyunBindings.Bind;
    return Effect.fn(function* (secret: SecretTarget) {
      const label = secretLabel(secret);
      const target = yield* locateSecret(secret);
      const resolve = yield* AliyunBindings.makeClientResolver;
      if (!globalThis.__ALCHEMY_RUNTIME__)
        yield* bind`${TAG}(${label})`({
          policyStatements: [
            { Effect: "Allow", Action: ["kms:PutSecretValue"], Resource: [secretArn(secret)] },
            ...(hasOwnKey(secret)
              ? [
                  {
                    Effect: "Allow" as const,
                    Action: ["kms:GenerateDataKey"],
                    Resource: [secretKeyArn(secret)],
                  },
                ]
              : []),
          ],
        });
      return ({
        secretData,
        secretDataType = "text",
        versionId = randomUUID(),
      }: PutSecretValueRequest): Effect.Effect<PutSecretValueResult, AliyunError> =>
        Effect.gen(function* () {
          const { secretName, region } = yield* target;
          const c = yield* resolve(region);
          const row = yield* c.rpc(
            "kms",
            "PutSecretValue",
            {
              SecretName: secretName,
              VersionId: versionId,
              SecretData: Redacted.isRedacted(secretData) ? Redacted.value(secretData) : secretData,
              SecretDataType: secretDataType,
            },
            schema,
          );
          return { versionId: row.VersionId };
        }).pipe(Effect.withSpan(`${TAG}(${label})`));
    });
  }),
);
