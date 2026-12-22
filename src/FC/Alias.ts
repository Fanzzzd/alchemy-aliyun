import { Unowned } from "alchemy/AdoptPolicy";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { z } from "zod";
import { invalid } from "../Errors.js";
import { optional, provider, replacement } from "../Lifecycle.js";
import type { Client } from "../Protocol/client.js";
import type { AliyunRegion } from "../Region.js";

export interface AliasProps {
  /** Changing it replaces the alias. */
  functionName: string;
  region?: AliyunRegion;
  /** Letters, digits, `_` or `-`. Changing it replaces the alias. */
  aliasName: string;
  /** Published version the alias points to, e.g. `"3"`. */
  versionId: string;
  /** Share of the traffic, from 0 to 1, for another version. `versionId` gets the rest. */
  additionalVersionWeight?: Record<string, number>;
  description?: string;
}
export interface AliasAttributes {
  functionName: string;
  region: string;
  aliasName: string;
  versionId: string;
  additionalVersionWeight: Record<string, number>;
  description: string;
}
/**
 * A name for a published version of a function. Callers and triggers that use
 * the alias as their qualifier follow it when it moves.
 *
 * ```ts
 * yield* Aliyun.FC.Alias("Live", {
 *   functionName: fn.functionName,
 *   aliasName: "live",
 *   versionId: "3",
 *   additionalVersionWeight: { "4": 0.1 },
 * });
 * ```
 */
export type Alias = Resource<"Aliyun.FC.Alias", AliasProps, AliasAttributes>;
export const Alias = Resource<Alias>("Aliyun.FC.Alias");

const schema = z.object({
  aliasName: z.string(),
  versionId: z.string(),
  description: z.string().nullish(),
  additionalVersionWeight: z.record(z.string(), z.number()).nullish(),
});
const path = (functionName: string) => "/functions/" + functionName + "/aliases";
const get = Effect.fn(function* (c: Client, functionName: string, aliasName: string) {
  const row = yield* optional(
    c.fc("GetAlias", "GET", path(functionName) + "/" + aliasName, undefined, schema),
  );
  return (
    row && {
      functionName,
      region: c.region,
      aliasName: row.aliasName,
      versionId: row.versionId,
      additionalVersionWeight: row.additionalVersionWeight ?? {},
      description: row.description ?? "",
    }
  );
});
export const aliasProvider = provider(Alias, (client) => ({
  stables: ["functionName", "region", "aliasName"],
  diff: ({ olds, news, output }) =>
    replacement<AliasProps>({ client, olds, news, output }, ["functionName", "aliasName"]),
  read: ({ olds, output }) =>
    Effect.gen(function* () {
      const target = output ?? olds;
      if (!target?.functionName || !target.aliasName) return;
      const live = yield* get(yield* client(target.region), target.functionName, target.aliasName);
      return live && !output ? Unowned(live) : live;
    }),
  reconcile: ({ news, output }) =>
    Effect.gen(function* () {
      const { functionName, region, aliasName, versionId, description = "" } = news;
      const additionalVersionWeight = news.additionalVersionWeight ?? {};
      if (!/^[A-Za-z_][\w-]{0,127}$/.test(aliasName))
        return yield* invalid("Invalid FC alias name");
      if (Object.values(additionalVersionWeight).some((w) => !(w >= 0 && w <= 1)))
        return yield* invalid("An FC alias weight is a share from 0 to 1");
      const c = yield* client(region);
      const payload = { versionId, description, additionalVersionWeight };
      // A create that failed halfway leaves an alias that state does not know yet.
      if (output ?? (yield* get(c, functionName, aliasName)))
        yield* c.fc(
          "UpdateAlias",
          "PUT",
          path(functionName) + "/" + aliasName,
          payload,
          z.unknown(),
        );
      else
        yield* c.fc(
          "CreateAlias",
          "POST",
          path(functionName),
          { ...payload, aliasName },
          z.unknown(),
        );
      return (
        (yield* get(c, functionName, aliasName)) ?? (yield* invalid("Missing FC alias after write"))
      );
    }),
  delete: ({ output: o }) =>
    client(o.region).pipe(
      Effect.flatMap((c) =>
        optional(
          c.fc(
            "DeleteAlias",
            "DELETE",
            path(o.functionName) + "/" + o.aliasName,
            undefined,
            z.unknown(),
          ),
        ),
      ),
      Effect.asVoid,
    ),
}));
