import { Cache, Context, Effect, Layer, Redacted, Option } from "effect";
import { HttpClient } from "effect/http/HttpClient";
import { lazyCredentials } from "alchemy/Auth/Resolve";
import { AliyunAuth, normalizeCredentials, type Credentials } from "./AuthProvider.js";
import { DEFAULT_ALIYUN_REGION, Region } from "./Region.js";
import { AliyunCredentialsError } from "./Errors.js";
import { makeClient } from "./Protocol/client.js";

const unavailable = () =>
  new AliyunCredentialsError({
    message: "Missing or invalid Aliyun credentials, region or endpoint",
  });
const build = (credentials: Effect.Effect<Credentials, unknown>) =>
  Effect.gen(function* () {
    const http = yield* HttpClient;
    const override = Option.getOrUndefined(yield* Effect.serviceOption(Region));
    const cached = yield* Effect.cached(credentials.pipe(Effect.mapError(unavailable)));
    const client = yield* Cache.make({
      capacity: 32,
      lookup: (requested: string | undefined) =>
        Effect.gen(function* () {
          const c = yield* cached;
          const r = requested?.trim() || override?.trim() || c.region || DEFAULT_ALIYUN_REGION;
          if (
            !/^[a-z0-9-]+$/.test(r) ||
            !c.accessKeyId.trim() ||
            !Redacted.value(c.accessKeySecret).trim() ||
            (c.accountId && !/^\d+$/.test(c.accountId)) ||
            (c.endpointOverride &&
              !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/?$/.test(c.endpointOverride))
          )
            return yield* unavailable();
          return yield* makeClient(http, c, r);
        }),
    });
    return (region?: string) => Cache.get(client, region);
  });
export class AliyunEnvironment extends Context.Service<
  AliyunEnvironment,
  Effect.Success<ReturnType<typeof build>>
>()("Aliyun/Environment") {
  static layer = (config: Credentials) =>
    Layer.effect(AliyunEnvironment, build(Effect.succeed(normalizeCredentials(config))));
  static live = Layer.effect(
    AliyunEnvironment,
    lazyCredentials<Credentials>()("Aliyun", (x) => x).pipe(Effect.flatMap(build)),
  ).pipe(Layer.provide(AliyunAuth));
}
