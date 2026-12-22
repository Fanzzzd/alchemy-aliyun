import type { Input } from "alchemy/Input";
import { Effect } from "effect";
import * as AliyunBindings from "../AliyunBindings.js";
import { ossArn } from "../Arn.js";
import { attribute, labelOf, mapInput } from "../BindingSupport.js";
import type { AliyunError } from "../Errors.js";
import type { Client } from "../Protocol/client.js";
import type { RamPolicyStatement } from "../RAM/PolicyDocument.js";
import type { Bucket } from "./Bucket.js";

/** A bucket outside the stack, or one a running function knows by name. */
export interface BucketRef {
  bucketName: string;
  /** @default the ambient region */
  region?: string;
}
/** What an OSS binding works on. */
export type BucketTarget = Bucket | BucketRef;
/** A RAM action, and whether it applies to the bucket or to the objects in it. */
export interface Grant {
  action: string;
  on: "bucket" | "objects";
}

export const bucketLabel = (bucket: BucketTarget) => labelOf(bucket, bucket.bucketName);
/** One statement per grant, each naming only this bucket. */
export const grantsOn = (bucket: BucketTarget, grants: readonly Grant[]) =>
  grants.map(({ action, on }): Input<RamPolicyStatement> => ({
    Effect: "Allow",
    Action: [action],
    Resource: [
      mapInput<string, string>(bucket.bucketName, (name) =>
        ossArn(name, on === "objects" ? "*" : undefined),
      ),
    ],
  }));
/** Read a bucket's name and region at request time. */
export const locate = Effect.fn(function* (bucket: BucketTarget) {
  const name = yield* attribute<string>(bucket.bucketName);
  const region = yield* attribute<string | undefined>(bucket.region);
  return Effect.all({ name, region });
});

/**
 * Shared body of the single-bucket OSS bindings. Every `<Op>Http.ts` is a
 * `Layer.effect` over it, and differs only in its grants and its request:
 *
 * - at deploy time it binds the grants to the host, on this bucket alone;
 * - at runtime it resolves the client and the bucket's name for each request.
 */
export const makeBucketHttpBinding = <Request, A>(options: {
  /** Fully qualified name of the binding, e.g. `Aliyun.OSS.GetObject`. */
  tag: string;
  grants: readonly Grant[];
  call: (client: Client, bucket: string, request: Request) => Effect.Effect<A, AliyunError>;
}) =>
  Effect.gen(function* () {
    const bind = yield* AliyunBindings.Bind;
    return Effect.fn(function* (bucket: BucketTarget) {
      const label = bucketLabel(bucket);
      const target = yield* locate(bucket);
      const resolve = yield* AliyunBindings.makeClientResolver;
      if (!globalThis.__ALCHEMY_RUNTIME__)
        yield* bind`${options.tag}(${label})`({
          policyStatements: grantsOn(bucket, options.grants),
        });
      return (request: Request): Effect.Effect<A, AliyunError> =>
        Effect.gen(function* () {
          const { name, region } = yield* target;
          return yield* options.call(yield* resolve(region), name, request);
        }).pipe(Effect.withSpan(`${options.tag}(${label})`));
    });
  });
