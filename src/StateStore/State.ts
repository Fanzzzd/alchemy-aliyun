import { makeBucketState, type BucketObjects } from "alchemy/State/BucketState";
import { State, StateStoreError } from "alchemy/State/State";
import {
  makeSealingCodec,
  StateEncryption,
  type StateEncryptionService,
} from "alchemy/State/StateEncryption";
import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import { Effect, Layer, Redacted } from "effect";
import { AliyunEnvironment } from "../Environment.js";
import type { Credentials } from "../AuthProvider.js";
import type { Client } from "../Protocol/client.js";
import { configureBucket } from "../OSS/Bucket.js";
import { optional } from "../Lifecycle.js";
import { invalid, retryTransient } from "../Errors.js";
import { sha256 } from "../Protocol/common.js";
import { claim, folderOf, MUTEX_PREFIX } from "./Ownership.js";
import { randomUUID } from "node:crypto";

export interface StateOptions {
  bucketName?: string;
  prefix?: string;
  region?: string;
  autoBootstrap?: boolean;
  encryption?: StateEncryptionService | Redacted.Redacted<string>;
  credentials?: Credentials;
}
/** The bucket that holds state: the one named, or one per account and region. */
export const stateBucketName = (c: Client, options: Pick<StateOptions, "bucketName">) =>
  options.bucketName
    ? Effect.succeed(options.bucketName)
    : Effect.map(c.accountId, (id) => `alchemy-state-${id}-${c.region}`);
const wrap = <A, E extends { message: string }>(op: Effect.Effect<A, E>) =>
  op.pipe(
    Effect.mapError((e) =>
      e instanceof StateStoreError
        ? e
        : new StateStoreError({
            message: e.message,
            cause: e instanceof Error ? e : undefined,
          }),
    ),
  );
const etag = (value: string) =>
  value ? Effect.succeed(value) : Effect.fail(invalid("OSS returned no ETag"));
export function bucketObjects(c: Client, bucket: string): BucketObjects {
  const read: BucketObjects["read"] = (key) =>
    wrap(
      Effect.gen(function* () {
        const r = yield* optional(c.oss(bucket, "GET", {}, { key }));
        if (r) return { text: r.text, version: yield* etag(r.etag) };
      }),
    );
  // OSS documents create-only PUT, but no portable If-Match on PUT or DELETE.
  // Serialize mutations of one key. Never break another writer's mutex.
  const guardPrefix = MUTEX_PREFIX;
  const guarded = <T>(key: string, mutate: Effect.Effect<T, StateStoreError>) =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        if (key.startsWith(guardPrefix))
          return yield* new StateStoreError({
            message: "Reserved OSS state key",
          });
        const mutex = guardPrefix + sha256(key);
        const owner = randomUUID();
        yield* wrap(
          c
            .oss(
              bucket,
              "PUT",
              {},
              {
                key: mutex,
                body: owner,
                headers: { "x-oss-forbid-overwrite": "true" },
                retry: false,
              },
            )
            .pipe(
              Effect.mapError((e) =>
                "code" in e && e.code === "FileAlreadyExists"
                  ? new StateStoreError({
                      message: "Another writer holds OSS state mutex " + mutex,
                    })
                  : e,
              ),
            ),
        );
        const result = yield* Effect.exit(restore(mutate));
        // A lost DELETE response may mean the key is already held by the
        // next writer. Check ownership before each retry of this release.
        let firstAttempt = true;
        const release = Effect.gen(function* () {
          if (!firstAttempt) {
            const current = yield* optional(c.oss(bucket, "GET", {}, { key: mutex, retry: false }));
            if (current?.text !== owner) return;
          }
          firstAttempt = false;
          yield* optional(c.oss(bucket, "DELETE", {}, { key: mutex, retry: false }));
        });
        yield* retryTransient(release, true).pipe(Effect.ignore);
        return yield* result;
      }),
    );
  const list = (prefix: string) =>
    wrap(c.list(bucket, prefix)).pipe(
      Effect.map((keys) => keys.filter((k) => !k.startsWith(guardPrefix))),
    );
  const remove: BucketObjects["delete"] = (key, version) =>
    guarded(
      key,
      Effect.gen(function* () {
        if (version !== undefined && (yield* read(key))?.version !== version) return;
        yield* wrap(optional(c.oss(bucket, "DELETE", {}, { key })));
      }),
    );
  return {
    listKeys: list,
    listChildren: (prefix) =>
      list(prefix).pipe(
        Effect.map((keys) => [
          ...new Set(
            keys
              .map((k) => k.slice(prefix.length))
              .filter((k) => k.includes("/"))
              .map((k) => k.split("/")[0]),
          ),
        ]),
      ),
    read,
    write: (key, body, condition) =>
      guarded(
        key,
        Effect.gen(function* () {
          const headers: Record<string, string> = {};
          if (condition) {
            if ("ifAbsent" in condition) headers["x-oss-forbid-overwrite"] = "true";
            else if ((yield* read(key))?.version !== condition.ifVersion) return;
          }
          const r = yield* wrap(
            c
              .oss(bucket, "PUT", {}, { key, body, headers })
              .pipe(
                Effect.catchTag("AliyunConflictError", (e) =>
                  condition && e.code === "FileAlreadyExists"
                    ? Effect.succeed(undefined)
                    : Effect.fail(e),
                ),
              ),
          );
          if (r) return yield* wrap(etag(r.etag));
        }),
      ),
    delete: remove,
    deleteMany: (keys) =>
      Effect.forEach(keys, (key) => remove(key), {
        concurrency: 8,
        discard: true,
      }),
  };
}
// Versioning or an incompatible endpoint can disable create-only PUT. Probe a
// disposable key before trusting the store with a deployment lease.
export const verifyConditions = Effect.fn(function* (o: BucketObjects, prefix: string) {
  const key = folderOf(prefix) + ".probe-" + randomUUID();
  const probe = Effect.gen(function* () {
    const first = yield* o.write(key, "first", { ifAbsent: true });
    const fail = new StateStoreError({
      message: "OSS endpoint does not enforce conditional writes and deletes",
    });
    if (!first || (yield* o.write(key, "collision", { ifAbsent: true }))) return yield* fail;
    const second = yield* o.write(key, "second", { ifVersion: first });
    if (!second || (yield* o.write(key, "stale", { ifVersion: first }))) return yield* fail;
    yield* o.delete(key, first);
    if ((yield* o.read(key))?.version !== second) return yield* fail;
    yield* o.delete(key, second);
    if (yield* o.read(key)) return yield* fail;
  });
  yield* probe.pipe(Effect.ensuring(o.delete(key).pipe(Effect.ignore)));
});
export const makeOssState = (options: StateOptions = {}) =>
  Effect.gen(function* () {
    const client = yield* AliyunEnvironment;
    const encryption = yield* StateEncryption;
    const objects = Effect.gen(function* () {
      const c = yield* client(options.region);
      const b = yield* stateBucketName(c, options);
      const create =
        options.autoBootstrap === true && !(yield* optional(c.oss(b, "GET", { bucketInfo: "" })));
      if (create) yield* configureBucket(c, b, {}, true);
      const store = bucketObjects(c, b);
      yield* verifyConditions(store, options.prefix ?? "alchemy");
      if (create) yield* claim(c, b, options.prefix ?? "");
      return store;
    });
    return yield* makeBucketState({
      id: "oss",
      label: "Aliyun OSS",
      prefix: options.prefix,
      objects: wrap(objects),
      codec: makeSealingCodec(encryption),
    });
  });
export function state(options: StateOptions = {}) {
  const encryption = options.encryption;
  const layer =
    encryption && !Redacted.isRedacted(encryption)
      ? Layer.succeed(StateEncryption, encryption)
      : passphraseEncryption({ passphrase: encryption }).pipe(Layer.orDie);
  return Layer.effect(State, makeOssState(options).pipe(Effect.map(Effect.succeed))).pipe(
    Layer.provide(layer),
    Layer.provide(
      options.credentials ? AliyunEnvironment.layer(options.credentials) : AliyunEnvironment.live,
    ),
  );
}
