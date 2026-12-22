import { Cache, Context, Effect, Layer, Option } from "effect";
import { HttpClient } from "effect/http/HttpClient";
import { lazyCredentials } from "alchemy/Auth/Resolve";
import { AliyunAuth, normalizeCredentials, type Credentials } from "./AuthProvider.js";
import { DEFAULT_ALIYUN_REGION, Region } from "./Region.js";
import { PropagationRetry } from "./Propagation.js";
import { connect, unavailable } from "./Protocol/connect.js";

const build = (credentials: Effect.Effect<Credentials, unknown>) =>
  Effect.gen(function* () {
    const http = yield* HttpClient;
    const propagation = yield* PropagationRetry;
    const override = Option.getOrUndefined(yield* Effect.serviceOption(Region));
    const cached = yield* Effect.cached(credentials.pipe(Effect.mapError(unavailable)));
    const client = yield* Cache.make({
      capacity: 32,
      lookup: (requested: string | undefined) =>
        Effect.gen(function* () {
          const c = yield* cached;
          const r = requested?.trim() || override?.trim() || c.region || DEFAULT_ALIYUN_REGION;
          return yield* connect(http, c, r).pipe(
            Effect.provideService(PropagationRetry, propagation),
          );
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
