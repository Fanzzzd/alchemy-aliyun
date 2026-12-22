import { isSealed } from "alchemy/State/StateEncryption";
import { decodeFqn } from "alchemy/FQN";
import { parseStoreFormat, STATE_STORE_FORMAT, STORE_FORMAT_FILE } from "alchemy/State/StoreFormat";
import { Effect } from "effect";
import { z } from "zod";
import { AliyunConflictError, invalid } from "../Errors.js";
import { optional } from "../Lifecycle.js";
import type { Client } from "../Protocol/client.js";

/** Keys of the objects that serialize writes to one state key. */
export const MUTEX_PREFIX = ".alchemy-mutex/";
/** The object that says which state a bucket was set up for, next to that state. */
export const OWNERSHIP_FILE = "__alchemy_aliyun_store__.json";
/** Raise it when a later version keeps state in a way this one would misread. */
const OWNERSHIP_FORMAT = 1;
const record = z.object({
  managedBy: z.literal("alchemy-aliyun"),
  formatVersion: z.number().int().positive(),
  bucketName: z.string(),
  prefix: z.string(),
});

/** The folder that holds the state: an empty string, or the prefix with one slash. */
export const folderOf = (prefix = "") => (prefix ? prefix.replace(/\/+$/, "") + "/" : "");
/** The JSON in an object. A record with secrets has one line about their encryption before it. */
const json = (text: string): unknown => {
  try {
    return JSON.parse(isSealed(text) ? text.slice(text.indexOf("\n") + 1) : text);
  } catch {
    return undefined;
  }
};

/**
 * Whether this package set the bucket up for state under this prefix. A record
 * that names another bucket or prefix was copied and says nothing about this
 * one. A record in a newer format is an error, because this version does not
 * know what the bucket holds.
 */
export const isOwned = Effect.fn(function* (c: Client, bucketName: string, prefix: string) {
  const key = folderOf(prefix) + OWNERSHIP_FILE;
  const found = yield* optional(c.oss(bucketName, "GET", {}, { key }));
  if (!found) return false;
  const { data } = record.safeParse(json(found.text));
  if (!data || data.bucketName !== bucketName || data.prefix !== folderOf(prefix)) return false;
  if (data.formatVersion > OWNERSHIP_FORMAT)
    return yield* invalid(
      `State bucket ${bucketName} has format ${data.formatVersion}, and this version of alchemy-aliyun knows format ${OWNERSHIP_FORMAT}. Upgrade it first`,
    );
  return true;
});
/** Record that the bucket holds state under this prefix. An existing record stays as it is. */
export const claim = Effect.fn(function* (c: Client, bucketName: string, prefix: string) {
  if (yield* isOwned(c, bucketName, prefix)) return;
  const key = folderOf(prefix) + OWNERSHIP_FILE;
  yield* c
    .oss(
      bucketName,
      "PUT",
      {},
      {
        key,
        contentType: "application/json",
        headers: { "x-oss-forbid-overwrite": "true" },
        body: JSON.stringify({
          managedBy: "alchemy-aliyun",
          formatVersion: OWNERSHIP_FORMAT,
          bucketName,
          prefix: folderOf(prefix),
        }),
      },
    )
    .pipe(
      Effect.catchIf(
        (e) => e instanceof AliyunConflictError && e.code === "FileAlreadyExists",
        () => Effect.void,
      ),
    );
  if (!(yield* isOwned(c, bucketName, prefix)))
    return yield* invalid(
      `oss://${bucketName}/${key} is not a record of this state bucket. Remove it, or use another bucket or prefix`,
    );
});

const entry = z.object({ fqn: z.string(), status: z.string() });
const tracked = z.union([
  entry.extend({ resourceType: z.string() }),
  entry.extend({ actionType: z.string() }),
]);
const lease = z.object({ token: z.string(), expiresAt: z.number() });
/**
 * Check for the content an object has to have to be state, chosen by its key.
 * Undefined when state never has such a key. Alchemy writes `<stack>/<stage>/<name>.json` and a few files with fixed
 * names. Anybody else can use such a key too, so the content has to fit as well.
 */
export function stateCheck(key: string, prefix: string): ((text: string) => boolean) | undefined {
  const root = folderOf(prefix);
  if (!key.startsWith(root)) return;
  const rest = key.slice(root.length);
  // A probe of the lock that crashed before it cleaned up. It holds one word.
  if (/^(alchemy\/)?\.probe-[0-9a-f-]{36}$/.test(rest)) return (text) => /^[a-z]{5,9}$/.test(text);
  if (rest === STORE_FORMAT_FILE)
    return (text) => (parseStoreFormat(text)?.format ?? Infinity) <= STATE_STORE_FORMAT;
  if (rest === OWNERSHIP_FILE) return () => true;
  const name = /^[^/]+\/[^/]+\/([^/]+)\.json$/.exec(rest)?.[1];
  if (name === undefined) return;
  if (name === "__lease__") return (text) => lease.safeParse(json(text)).success;
  // The output of a stack is any JSON value, but no other file has that name.
  if (name === "__stack_output__") return (text) => json(text) !== undefined;
  return (text) => {
    const { data } = tracked.safeParse(json(text));
    return data !== undefined && decodeFqn(name) === decodeFqn(data.fqn);
  };
}
/** Whether the object is the lease of a deployment that still runs. */
export const isHeld = (key: string, text: string, now: number) =>
  key.endsWith("/__lease__.json") && (lease.safeParse(json(text)).data?.expiresAt ?? 0) > now;
