import { Effect, Layer, Redacted } from "effect";
import { z } from "zod";
import * as AliyunBindings from "../AliyunBindings.js";
import { invalid, type AliyunError } from "../Errors.js";
import {
  accepted,
  instanceArn,
  instanceLabel,
  locateInstance,
  type InstanceTarget,
} from "./api.js";
import {
  GetAuthorizationToken,
  type GetAuthorizationTokenRequest,
  type GetAuthorizationTokenResult,
} from "./GetAuthorizationToken.js";

const TAG = "Aliyun.CR.GetAuthorizationToken";
const schema = accepted.extend({
  TempUsername: z.string(),
  AuthorizationToken: z.string().transform((token) => Redacted.make(token)),
  ExpireTime: z.number().transform((time) => new Date(time)),
});
export const GetAuthorizationTokenHttp = Layer.effect(
  GetAuthorizationToken,
  Effect.gen(function* () {
    const bind = yield* AliyunBindings.Bind;
    return Effect.fn(function* (instance: InstanceTarget) {
      const label = instanceLabel(instance);
      const target = yield* locateInstance(instance);
      const resolve = yield* AliyunBindings.makeClientResolver;
      if (!globalThis.__ALCHEMY_RUNTIME__)
        yield* bind`${TAG}(${label})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: ["cr:GetAuthorizationToken"],
              Resource: [instanceArn(instance)],
            },
          ],
        });
      return ({ expiresInHours = 1 }: GetAuthorizationTokenRequest = {}): Effect.Effect<
        GetAuthorizationTokenResult,
        AliyunError
      > =>
        Effect.gen(function* () {
          if (!Number.isInteger(expiresInHours) || expiresInHours < 1 || expiresInHours > 24)
            return yield* invalid("A registry login lasts 1 to 24 whole hours");
          const { instanceId, region } = yield* target;
          const c = yield* resolve(region);
          const row = yield* c.rpc(
            "cr",
            "GetAuthorizationToken",
            { InstanceId: instanceId, ExpiresInHours: expiresInHours },
            schema,
          );
          return {
            username: row.TempUsername,
            password: row.AuthorizationToken,
            expiresAt: row.ExpireTime,
          };
        }).pipe(Effect.withSpan(`${TAG}(${label})`));
    });
  }),
);
