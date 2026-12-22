import { Unowned } from "alchemy/AdoptPolicy";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { z } from "zod";
import { invalid } from "../Errors.js";
import { optional, provider, replacement } from "../Lifecycle.js";
import type { Client } from "../Protocol/client.js";
import type { AliyunRegion } from "../Region.js";

export interface ConcurrencyConfigProps {
  /** Changing it replaces the configuration. */
  functionName: string;
  region?: AliyunRegion;
  /**
   * Share of the account's concurrency kept for this function. It is also the
   * most the function may use.
   */
  reservedConcurrency: number;
}
export interface ConcurrencyConfigAttributes {
  functionName: string;
  region: string;
  reservedConcurrency: number;
}
/**
 * Reserves concurrency for a function, so other functions cannot use it up.
 *
 * ```ts
 * yield* Aliyun.FC.ConcurrencyConfig("Reserved", {
 *   functionName: api.functionName,
 *   reservedConcurrency: 20,
 * });
 * ```
 */
export type ConcurrencyConfig = Resource<
  "Aliyun.FC.ConcurrencyConfig",
  ConcurrencyConfigProps,
  ConcurrencyConfigAttributes
>;
export const ConcurrencyConfig = Resource<ConcurrencyConfig>("Aliyun.FC.ConcurrencyConfig");

const schema = z.object({ reservedConcurrency: z.number().nullish() });
const path = (functionName: string) => "/functions/" + functionName + "/concurrency";
const get = Effect.fn(function* (c: Client, functionName: string) {
  const row = yield* optional(
    c.fc("GetConcurrencyConfig", "GET", path(functionName), undefined, schema),
  );
  const reservedConcurrency = row?.reservedConcurrency;
  if (reservedConcurrency === undefined || reservedConcurrency === null) return;
  return { functionName, region: c.region, reservedConcurrency };
});
export const concurrencyConfigProvider = provider(ConcurrencyConfig, (client) => ({
  stables: ["functionName", "region"],
  diff: ({ olds, news, output }) =>
    replacement<ConcurrencyConfigProps>({ client, olds, news, output }, ["functionName"]),
  read: ({ olds, output }) =>
    Effect.gen(function* () {
      const target = output ?? olds;
      if (!target?.functionName) return;
      const live = yield* get(yield* client(target.region), target.functionName);
      return live && !output ? Unowned(live) : live;
    }),
  reconcile: ({ news: { functionName, region, reservedConcurrency } }) =>
    Effect.gen(function* () {
      if (!Number.isInteger(reservedConcurrency) || reservedConcurrency < 0)
        return yield* invalid("reservedConcurrency must be a whole number from 0");
      const c = yield* client(region);
      yield* c.fc(
        "PutConcurrencyConfig",
        "PUT",
        path(functionName),
        { reservedConcurrency },
        z.unknown(),
      );
      return (
        (yield* get(c, functionName)) ??
        (yield* invalid("Missing FC concurrency configuration after write"))
      );
    }),
  delete: ({ output: o }) =>
    client(o.region).pipe(
      Effect.flatMap((c) =>
        optional(
          c.fc("DeleteConcurrencyConfig", "DELETE", path(o.functionName), undefined, z.unknown()),
        ),
      ),
      Effect.asVoid,
    ),
}));
