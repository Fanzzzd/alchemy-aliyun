import { Resource } from "alchemy/Resource";
import { Effect, Redacted } from "effect";
import { z } from "zod";
import { optional, provider, replacement } from "../Lifecycle.js";
import { isUnknownEntity, whilePropagating } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";

export interface AccessKeyProps {
  /** Changing it replaces the key. */
  userName: string;
  /** @default "Active" */
  status?: "Active" | "Inactive";
}
export interface AccessKeyAttributes {
  userName: string;
  accessKeyId: string;
  /** Known only from the create call. State keeps it sealed. */
  accessKeySecret: Redacted.Redacted<string>;
  status: "Active" | "Inactive";
}
/**
 * A long-lived access key of a RAM user. RAM shows the secret once and allows
 * two keys per user, so an existing key cannot be adopted.
 */
export type AccessKey = Resource<"Aliyun.RAM.AccessKey", AccessKeyProps, AccessKeyAttributes>;
export const AccessKey = Resource<AccessKey>("Aliyun.RAM.AccessKey");

const status = z.enum(["Active", "Inactive"]);
const created = z.object({
  AccessKey: z.object({ AccessKeyId: z.string(), AccessKeySecret: z.string(), Status: status }),
});
const listed = z.object({
  AccessKeys: z.object({
    AccessKey: z.array(z.object({ AccessKeyId: z.string(), Status: status })).default([]),
  }),
});
const find = Effect.fn(function* (c: Client, key: AccessKeyAttributes) {
  const rows = yield* optional(c.rpc("ram", "ListAccessKeys", { UserName: key.userName }, listed));
  const row = rows?.AccessKeys.AccessKey.find((k) => k.AccessKeyId === key.accessKeyId);
  return row && { ...key, status: row.Status };
});
const setStatus = (c: Client, key: AccessKeyAttributes, wanted: AccessKeyAttributes["status"]) =>
  c.rpc(
    "ram",
    "UpdateAccessKey",
    { UserName: key.userName, UserAccessKeyId: key.accessKeyId, Status: wanted },
    z.unknown(),
  );
const removeKey = (c: Client, key: AccessKeyAttributes) =>
  optional(
    c.rpc(
      "ram",
      "DeleteAccessKey",
      { UserName: key.userName, UserAccessKeyId: key.accessKeyId },
      z.unknown(),
    ),
  ).pipe(Effect.asVoid);
export const accessKeyProvider = provider(AccessKey, (client) => ({
  stables: ["userName", "accessKeyId", "accessKeySecret"],
  diff: ({ olds, news, output }) =>
    replacement<AccessKeyProps>({ client, olds, news, output, identityDefaults: {} }, ["userName"]),
  read: ({ output }) =>
    output ? client().pipe(Effect.flatMap((c) => find(c, output))) : Effect.succeed(undefined),
  reconcile: ({ news, output }) =>
    Effect.gen(function* () {
      const c = yield* client();
      const { userName, status: wanted = "Active" } = news;
      if (output) {
        yield* setStatus(c, output, wanted);
        return { ...output, status: wanted };
      }
      // RAM refuses a user it does not know yet before it creates anything.
      const { AccessKey: row } = yield* whilePropagating(
        c,
        c.rpc("ram", "CreateAccessKey", { UserName: userName }, created),
        isUnknownEntity,
      );
      const key = {
        userName,
        accessKeyId: row.AccessKeyId,
        accessKeySecret: Redacted.make(row.AccessKeySecret),
        status: wanted,
      };
      // Nobody can read the secret again, so a key that state does not get to know is removed.
      if (row.Status !== wanted)
        yield* setStatus(c, key, wanted).pipe(
          Effect.onError(() => Effect.ignore(removeKey(c, key))),
        );
      return key;
    }),
  delete: ({ output }) => client().pipe(Effect.flatMap((c) => removeKey(c, output))),
}));
