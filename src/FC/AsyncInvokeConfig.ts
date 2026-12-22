import { Unowned } from "alchemy/AdoptPolicy";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { z } from "zod";
import { invalid } from "../Errors.js";
import { optional, provider, replacement } from "../Lifecycle.js";
import type { Client } from "../Protocol/client.js";
import type { AliyunRegion } from "../Region.js";

/** Where the result of an asynchronous invocation goes, as an ACS resource name. */
export interface AsyncDestination {
  destination: string;
}
export interface AsyncInvokeConfigProps {
  /** Changing it replaces the configuration. */
  functionName: string;
  region?: AliyunRegion;
  /** Version or alias. Changing it replaces the configuration. @default "LATEST" */
  qualifier?: string;
  /** Drop an event that waited this long, 1 to 604800 seconds. @default 86400 */
  maxAsyncEventAgeInSeconds?: number;
  /** Retries after a failed invocation, 0 to 8. @default 3 */
  maxAsyncRetryAttempts?: number;
  destinationConfig?: { onSuccess?: AsyncDestination; onFailure?: AsyncDestination };
}
export interface AsyncInvokeConfigAttributes {
  functionName: string;
  region: string;
  qualifier: string;
  maxAsyncEventAgeInSeconds: number;
  maxAsyncRetryAttempts: number;
  destinationConfig: { onSuccess?: AsyncDestination; onFailure?: AsyncDestination };
}
/**
 * How Function Compute handles asynchronous invocations of a function: how long
 * events wait, how often a failure is retried, and where results go. A function
 * with a destination needs permission to write to it.
 *
 * ```ts
 * yield* Aliyun.FC.AsyncInvokeConfig("Async", {
 *   functionName: worker.functionName,
 *   maxAsyncRetryAttempts: 1,
 *   destinationConfig: { onFailure: { destination: deadLetters.arn } },
 * });
 * ```
 */
export type AsyncInvokeConfig = Resource<
  "Aliyun.FC.AsyncInvokeConfig",
  AsyncInvokeConfigProps,
  AsyncInvokeConfigAttributes
>;
export const AsyncInvokeConfig = Resource<AsyncInvokeConfig>("Aliyun.FC.AsyncInvokeConfig");

const LATEST = "LATEST";
const DEFAULTS = { maxAsyncEventAgeInSeconds: 86400, maxAsyncRetryAttempts: 3 };
// FC may leave a destination out, or send it without a value.
const destination = z
  .object({ destination: z.string().nullish() })
  .nullish()
  .transform((d) => (d?.destination ? { destination: d.destination } : undefined));
const schema = z.object({
  maxAsyncEventAgeInSeconds: z.number().nullish(),
  maxAsyncRetryAttempts: z.number().nullish(),
  destinationConfig: z.object({ onSuccess: destination, onFailure: destination }).nullish(),
});
const path = (functionName: string) => "/functions/" + functionName + "/async-invoke-config";
const get = Effect.fn(function* (c: Client, functionName: string, qualifier: string) {
  const row = yield* optional(
    c.fc("GetAsyncInvokeConfig", "GET", path(functionName), undefined, schema, { qualifier }),
  );
  if (!row) return;
  const { onSuccess, onFailure } = row.destinationConfig ?? {};
  return {
    functionName,
    region: c.region,
    qualifier,
    maxAsyncEventAgeInSeconds: row.maxAsyncEventAgeInSeconds ?? DEFAULTS.maxAsyncEventAgeInSeconds,
    maxAsyncRetryAttempts: row.maxAsyncRetryAttempts ?? DEFAULTS.maxAsyncRetryAttempts,
    destinationConfig: { ...(onSuccess && { onSuccess }), ...(onFailure && { onFailure }) },
  } satisfies AsyncInvokeConfigAttributes;
});
const between = (value: number, min: number, max: number) =>
  Number.isInteger(value) && value >= min && value <= max;
export const asyncInvokeConfigProvider = provider(AsyncInvokeConfig, (client) => ({
  stables: ["functionName", "region", "qualifier"],
  diff: ({ olds, news, output }) =>
    replacement<AsyncInvokeConfigProps>(
      { client, olds, news, output, identityDefaults: { qualifier: LATEST } },
      ["functionName", "qualifier"],
    ),
  read: ({ olds, output }) =>
    Effect.gen(function* () {
      const target = output ?? olds;
      if (!target?.functionName) return;
      const live = yield* get(
        yield* client(target.region),
        target.functionName,
        target.qualifier ?? LATEST,
      );
      return live && !output ? Unowned(live) : live;
    }),
  reconcile: ({ news }) =>
    Effect.gen(function* () {
      const { functionName, region, qualifier = LATEST, destinationConfig = {} } = news;
      const maxAsyncEventAgeInSeconds =
        news.maxAsyncEventAgeInSeconds ?? DEFAULTS.maxAsyncEventAgeInSeconds;
      const maxAsyncRetryAttempts = news.maxAsyncRetryAttempts ?? DEFAULTS.maxAsyncRetryAttempts;
      if (!between(maxAsyncEventAgeInSeconds, 1, 604800))
        return yield* invalid("maxAsyncEventAgeInSeconds must be a whole number from 1 to 604800");
      if (!between(maxAsyncRetryAttempts, 0, 8))
        return yield* invalid("maxAsyncRetryAttempts must be a whole number from 0 to 8");
      const c = yield* client(region);
      yield* c.fc(
        "PutAsyncInvokeConfig",
        "PUT",
        path(functionName),
        { maxAsyncEventAgeInSeconds, maxAsyncRetryAttempts, destinationConfig },
        z.unknown(),
        { qualifier },
      );
      return (
        (yield* get(c, functionName, qualifier)) ??
        (yield* invalid("Missing FC async configuration after write"))
      );
    }),
  delete: ({ output: o }) =>
    client(o.region).pipe(
      Effect.flatMap((c) =>
        optional(
          c.fc("DeleteAsyncInvokeConfig", "DELETE", path(o.functionName), undefined, z.unknown(), {
            qualifier: o.qualifier,
          }),
        ),
      ),
      Effect.asVoid,
    ),
}));
