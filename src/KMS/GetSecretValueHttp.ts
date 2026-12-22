import { Effect, Layer, Redacted } from "effect";
import * as AliyunBindings from "../AliyunBindings.js";
import type { AliyunError } from "../Errors.js";
import {
  hasOwnKey,
  locateSecret,
  secretArn,
  secretKeyArn,
  secretLabel,
  secretValueSchema,
  type SecretTarget,
} from "./api.js";
import { GetSecretValue, type GetSecretValueRequest, type SecretValue } from "./GetSecretValue.js";

const TAG = "Aliyun.KMS.GetSecretValue";
export const GetSecretValueHttp = Layer.effect(
  GetSecretValue,
  Effect.gen(function* () {
    const bind = yield* AliyunBindings.Bind;
    return Effect.fn(function* (secret: SecretTarget) {
      const label = secretLabel(secret);
      const target = yield* locateSecret(secret);
      const resolve = yield* AliyunBindings.makeClientResolver;
      if (!globalThis.__ALCHEMY_RUNTIME__)
        yield* bind`${TAG}(${label})`({
          policyStatements: [
            { Effect: "Allow", Action: ["kms:GetSecretValue"], Resource: [secretArn(secret)] },
            ...(hasOwnKey(secret)
              ? [
                  {
                    Effect: "Allow" as const,
                    Action: ["kms:Decrypt"],
                    Resource: [secretKeyArn(secret)],
                  },
                ]
              : []),
          ],
        });
      return ({ versionStage, versionId }: GetSecretValueRequest = {}): Effect.Effect<
        SecretValue,
        AliyunError
      > =>
        Effect.gen(function* () {
          const { secretName, region } = yield* target;
          const c = yield* resolve(region);
          const row = yield* c.rpc(
            "kms",
            "GetSecretValue",
            { SecretName: secretName, VersionStage: versionStage, VersionId: versionId },
            secretValueSchema,
          );
          return {
            secretData: Redacted.make(row.SecretData),
            secretDataType: row.SecretDataType,
            versionId: row.VersionId,
            versionStages: row.VersionStages.VersionStage,
          };
        }).pipe(Effect.withSpan(`${TAG}(${label})`));
    });
  }),
);
