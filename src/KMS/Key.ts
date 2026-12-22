import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { z } from "zod";
import { invalid } from "../Errors.js";
import { optional, provider, replacement } from "../Lifecycle.js";
import { readBack } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";
import type { AliyunRegion } from "../Region.js";
import { pages } from "./api.js";

export interface KeyProps {
  /** Changing it replaces the key. @default the region of the credentials */
  region?: AliyunRegion;
  description?: string;
  /** For example `Aliyun_AES_256` or `RSA_2048`. Changing it replaces the key. @default "Aliyun_AES_256" */
  keySpec?: string;
  /** Changing it replaces the key. @default what `keySpec` is made for */
  keyUsage?: "ENCRYPT/DECRYPT" | "SIGN/VERIFY";
  /** `EXTERNAL` expects you to import the key material. Changing it replaces the key. @default "Aliyun_KMS" */
  origin?: "Aliyun_KMS" | "EXTERNAL";
  /** The KMS instance that holds the key. Changing it replaces the key. @default the shared default */
  dkmsInstanceId?: string;
  /** A disabled key keeps its data but refuses every operation. @default true */
  enabled?: boolean;
  /**
   * Days between the deletion of this resource and that of the key, from 7 to 366.
   * Until then `CancelKeyDeletion` brings the key back. @default 30
   */
  pendingWindowInDays?: number;
}
export interface KeyAttributes {
  keyId: string;
  arn: string;
  region: string;
  description: string;
  keySpec: string;
  keyUsage: string;
  origin: string;
  protectionLevel: string;
  keyState: string;
  dkmsInstanceId?: string;
}
/**
 * A key of Key Management Service. What it encrypted is lost with it, so deleting
 * this resource only schedules the deletion of the key.
 */
export type Key = Resource<"Aliyun.KMS.Key", KeyProps, KeyAttributes>;
export const Key = Resource<Key>("Aliyun.KMS.Key");

const schema = z.object({
  KeyMetadata: z.object({
    KeyId: z.string(),
    Arn: z.string(),
    KeyState: z.string(),
    KeySpec: z.string(),
    KeyUsage: z.string(),
    Origin: z.string(),
    ProtectionLevel: z.string(),
    Description: z.string().nullish(),
    DKMSInstanceId: z.string().nullish(),
  }),
});
const attributesOf = (c: Client, { KeyMetadata: key }: z.infer<typeof schema>): KeyAttributes => ({
  keyId: key.KeyId,
  arn: key.Arn,
  region: c.region,
  description: key.Description ?? "",
  keySpec: key.KeySpec,
  keyUsage: key.KeyUsage,
  origin: key.Origin,
  protectionLevel: key.ProtectionLevel,
  keyState: key.KeyState,
  ...(key.DKMSInstanceId ? { dkmsInstanceId: key.DKMSInstanceId } : {}),
});
const get = (c: Client, keyId: string) =>
  optional(c.rpc("kms", "DescribeKey", { KeyId: keyId }, schema)).pipe(
    Effect.map((row) => row && attributesOf(c, row)),
  );
/**
 * A key has no name of its own. This tag tells which resource it belongs to, so a
 * create whose answer got lost does not leave a key behind that nobody knows.
 */
const OWNER = "alchemy:instance";
const listed = z.object({
  TotalCount: z.number(),
  Keys: z.object({ Key: z.array(z.object({ KeyId: z.string() })).default([]) }),
});
const findOwn = Effect.fn(function* (c: Client, instanceId: string) {
  const filters = JSON.stringify([
    { Key: "TagKey", Values: [OWNER] },
    { Key: "TagValue", Values: [instanceId] },
  ]);
  const keys = yield* pages(
    (page) => c.rpc("kms", "ListKeys", { Filters: filters, ...page }, listed),
    (page) => page.Keys.Key,
  );
  // Every replacement gets an instance ID of its own, so there is one key at most.
  return keys.length ? yield* get(c, keys[0].KeyId) : undefined;
});
export const keyProvider = provider(Key, (client) => ({
  stables: ["keyId", "arn", "region", "keySpec", "keyUsage", "origin", "protectionLevel"],
  diff: ({ olds, news, output }) =>
    replacement<KeyProps>(
      {
        client,
        olds,
        news,
        output,
        identityDefaults: { keySpec: "Aliyun_AES_256", origin: "Aliyun_KMS" },
      },
      ["keySpec", "keyUsage", "origin", "dkmsInstanceId"],
    ),
  read: ({ output, olds, instanceId }) =>
    Effect.gen(function* () {
      const c = yield* client(output?.region ?? olds?.region);
      return output ? yield* get(c, output.keyId) : yield* findOwn(c, instanceId);
    }),
  reconcile: ({ instanceId, news = {}, output }) =>
    Effect.gen(function* () {
      const { description = "", enabled = true, pendingWindowInDays = 30 } = news;
      if (!(pendingWindowInDays >= 7 && pendingWindowInDays <= 366))
        return yield* invalid("pendingWindowInDays must be between 7 and 366");
      const c = yield* client(news.region);
      const known = output
        ? yield* get(c, output.keyId)
        : // A create that failed halfway leaves a key that state does not know yet.
          yield* findOwn(c, instanceId);
      if (output && !known)
        return yield* invalid(
          `KMS key ${output.keyId} is gone, and with it everything it encrypted. Another logical ID creates a new key`,
        );
      const live =
        known ??
        attributesOf(
          c,
          yield* c.rpc(
            "kms",
            "CreateKey",
            {
              Description: description,
              KeySpec: news.keySpec,
              KeyUsage: news.keyUsage,
              Origin: news.origin,
              DKMSInstanceId: news.dkmsInstanceId,
              Tags: JSON.stringify([{ TagKey: OWNER, TagValue: instanceId }]),
            },
            schema,
          ),
        );
      const key = { KeyId: live.keyId };
      const pending = live.keyState === "PendingDeletion";
      // A key whose deletion is cancelled is enabled again.
      if (pending) yield* c.rpc("kms", "CancelKeyDeletion", key, z.unknown());
      const isEnabled = pending || live.keyState === "Enabled";
      if (live.description !== description)
        yield* c.rpc(
          "kms",
          "UpdateKeyDescription",
          { ...key, Description: description },
          z.unknown(),
        );
      // A key without its material is neither. It is enabled by importing the material.
      const settled = live.keyState === "PendingImport";
      if (!settled && isEnabled !== enabled)
        yield* c.rpc("kms", enabled ? "EnableKey" : "DisableKey", key, z.unknown());
      return yield* readBack(
        c,
        "KMS key " + live.keyId,
        get(c, live.keyId),
        (now) =>
          now.description === description &&
          (settled || now.keyState === (enabled ? "Enabled" : "Disabled")),
      );
    }),
  delete: ({ olds, output }) =>
    Effect.gen(function* () {
      const c = yield* client(output.region);
      const live = yield* get(c, output.keyId);
      if (!live || live.keyState === "PendingDeletion") return;
      yield* optional(
        c.rpc(
          "kms",
          "ScheduleKeyDeletion",
          { KeyId: output.keyId, PendingWindowInDays: olds?.pendingWindowInDays ?? 30 },
          z.unknown(),
        ),
      );
    }),
}));
