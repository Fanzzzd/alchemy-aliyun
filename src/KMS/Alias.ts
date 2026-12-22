import { Unowned } from "alchemy/AdoptPolicy";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { z } from "zod";
import { kmsArn } from "../Arn.js";
import { invalid } from "../Errors.js";
import { optional, physical, provider, replacement } from "../Lifecycle.js";
import { readBack } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";
import type { AliyunRegion } from "../Region.js";
import { pages } from "./api.js";

export interface AliasProps {
  /** Starts with `alias/`. Changing it replaces the alias. @default generated */
  aliasName?: string;
  /** The key it stands for. It can change in place. */
  keyId: string;
  /** The region of the key. Changing it replaces the alias. @default the region of the credentials */
  region?: AliyunRegion;
}
export interface AliasAttributes {
  aliasName: string;
  keyId: string;
  arn: string;
  region: string;
}
/** A readable name for a {@link Key}, which can move to another key without a change to its users. */
export type Alias = Resource<"Aliyun.KMS.Alias", AliasProps, AliasAttributes>;
export const Alias = Resource<Alias>("Aliyun.KMS.Alias");

const listed = z.object({
  TotalCount: z.number(),
  Aliases: z.object({
    Alias: z.array(z.object({ AliasName: z.string(), KeyId: z.string() })).default([]),
  }),
});
const get = Effect.fn(function* (c: Client, aliasName: string) {
  const aliases = yield* pages(
    (page) => c.rpc("kms", "ListAliases", page, listed),
    (page) => page.Aliases.Alias,
  );
  const row = aliases.find((alias) => alias.AliasName === aliasName);
  if (!row) return;
  const arn = kmsArn(c.region, yield* c.accountId, aliasName);
  return { aliasName, keyId: row.KeyId, arn, region: c.region };
});
export const keyAliasProvider = provider(Alias, (client) => ({
  stables: ["aliasName", "arn", "region"],
  diff: ({ olds, news, output }) =>
    replacement<AliasProps>({ client, olds, news, output }, ["aliasName"]),
  read: ({ output, olds }) =>
    Effect.gen(function* () {
      const name = output?.aliasName ?? olds?.aliasName;
      if (!name) return;
      const live = yield* get(yield* client(output?.region ?? olds?.region), name);
      return live && !output ? Unowned(live) : live;
    }),
  reconcile: ({ id, instanceId, news, output }) =>
    Effect.gen(function* () {
      const c = yield* client(news.region);
      const aliasName =
        output?.aliasName ?? news.aliasName ?? "alias/" + (yield* physical(id, instanceId));
      if (!/^alias\/(?!acs)[\w/-]{1,249}$/.test(aliasName))
        return yield* invalid(
          "An alias is alias/ and up to 249 letters, digits, _, - or /, and does not start with alias/acs",
        );
      // A create that failed halfway leaves an alias that state does not know yet.
      const live = yield* get(c, aliasName);
      if (live?.keyId !== news.keyId)
        yield* c.rpc(
          "kms",
          live ? "UpdateAlias" : "CreateAlias",
          { AliasName: aliasName, KeyId: news.keyId },
          z.unknown(),
        );
      return yield* readBack(
        c,
        "KMS " + aliasName,
        get(c, aliasName),
        (alias) => alias.keyId === news.keyId,
      );
    }),
  delete: ({ output }) =>
    client(output.region).pipe(
      Effect.flatMap((c) =>
        optional(c.rpc("kms", "DeleteAlias", { AliasName: output.aliasName }, z.unknown())),
      ),
      Effect.asVoid,
    ),
}));
