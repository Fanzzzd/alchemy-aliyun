import { STORE_FORMAT_FILE } from "alchemy/State/StoreFormat";
import { Clock, Effect } from "effect";
import { z } from "zod";
import { AliyunEnvironment } from "../Environment.js";
import { AliyunConflictError, invalid } from "../Errors.js";
import { optional } from "../Lifecycle.js";
import { configureBucket } from "../OSS/Bucket.js";
import type { Client } from "../Protocol/client.js";
import { decode } from "../Protocol/xml.js";
import {
  claim,
  folderOf,
  isHeld,
  isOwned,
  MUTEX_PREFIX,
  OWNERSHIP_FILE,
  stateCheck,
} from "../StateStore/Ownership.js";
import {
  bucketObjects,
  stateBucketName,
  verifyConditions,
  type StateOptions,
} from "../StateStore/State.js";

/** Which state bucket to manage. Use the same values as in `state(...)`. */
export type StateBucketOptions = Pick<StateOptions, "bucketName" | "prefix" | "region">;
export interface StateBucketLocation {
  bucketName: string;
  region: string;
  /** Key prefix of the state, or an empty string. */
  prefix: string;
}
export interface BootstrapResult {
  /** `created` a new bucket, `adopted` an existing one, or `redeployed` its settings. */
  status: "created" | "adopted" | "redeployed";
  store: "oss";
  location: StateBucketLocation;
}
export interface TeardownResult {
  /** What was deleted, as `oss://` URLs. Empty when there was nothing to delete. */
  deleted: string[];
}
export interface StateStoreStatus {
  store: "oss";
  location: StateBucketLocation;
  exists: boolean;
  /** Whether `bootstrap` or `autoBootstrap` set the bucket up. `teardown` needs it. */
  owned: boolean;
  /** Whether Alchemy has written state here. */
  initialized: boolean;
  /** Number of state objects under the prefix. */
  objects: number;
  /** Writes in progress, or left behind by a writer that crashed. */
  mutexes: number;
  /** Only `Disabled` works. OSS ignores create-only writes in a bucket with versioning. */
  versioning: "Disabled" | "Enabled" | "Suspended";
  encryption: "AES256" | "KMS" | "None" | "Other";
  blockPublicAccess: boolean;
}

const info = z.object({
  BucketInfo: z.object({
    Bucket: z.object({
      Location: z.string(),
      Versioning: z.string().optional(),
      ServerSideEncryptionRule: z.object({ SSEAlgorithm: z.string() }).optional(),
    }),
  }),
});
const access = z.object({
  PublicAccessBlockConfiguration: z.object({ BlockPublicAccess: z.stringbool() }),
});

/** Only `true` will do. A caller without types may pass on `"false"` from an environment variable. */
const isForced = (options: { force?: boolean }) => options.force === true;
const locate = Effect.fn(function* (options: StateBucketOptions) {
  const c = yield* (yield* AliyunEnvironment)(options.region);
  const location: StateBucketLocation = {
    bucketName: yield* stateBucketName(c, options),
    region: c.region,
    prefix: options.prefix ?? "",
  };
  return { c, location };
});
/** Read the bucket, and refuse one in another region or one that OSS lets us see but not use. */
const inspect = Effect.fn(function* (c: Client, { bucketName, region }: StateBucketLocation) {
  const found = yield* optional(c.oss(bucketName, "GET", { bucketInfo: "" }));
  if (!found) return;
  const { Bucket: bucket } = (yield* decode(info, found.text, true)).BucketInfo;
  if (bucket.Location !== "oss-" + region)
    return yield* invalid(`State bucket ${bucketName} is in ${bucket.Location}, not in ${region}`);
  return bucket;
});

/**
 * Create the bucket that holds Alchemy state, or check an existing one. The
 * bucket is private, encrypted and closed to public access. An existing bucket
 * keeps its settings unless `force` is set. Either way the call proves that OSS
 * enforces create-only writes there, which the deployment lock depends on, and
 * leaves a record that this package manages the state there.
 */
export const bootstrapStateBucket = Effect.fn("Aliyun.Alchemist.bootstrapStateBucket")(function* (
  options: StateBucketOptions & {
    /** Apply the secure defaults to a bucket that already exists. @default false */
    force?: boolean;
  } = {},
) {
  const force = isForced(options);
  const { c, location } = yield* locate(options);
  const { bucketName, prefix } = location;
  const existing = yield* inspect(c, location);
  if (existing?.Versioning)
    return yield* invalid(
      `State bucket ${bucketName} has versioning, so OSS ignores the create-only writes that lock state. Use another bucket`,
    );
  if (!existing || force) yield* configureBucket(c, bucketName, {}, !existing);
  yield* verifyConditions(bucketObjects(c, bucketName), prefix || "alchemy");
  yield* claim(c, bucketName, prefix);
  const result: BootstrapResult = {
    status: !existing ? "created" : force ? "redeployed" : "adopted",
    store: "oss",
    location,
  };
  return result;
});

/** Fail unless the bucket holds state of this package, nothing else, and nobody writes to it. */
const assertOnlyState = Effect.fn(function* (
  c: Client,
  { bucketName, prefix }: StateBucketLocation,
  keys: readonly string[],
) {
  if (keys.some((key) => key.startsWith(MUTEX_PREFIX)))
    return yield* invalid(
      `State bucket ${bucketName} has a write in progress or an abandoned mutex. Use force to delete it anyway`,
    );
  const foreign = (key: string) =>
    invalid(
      `Bucket ${bucketName} holds ${key}, which this version does not know as Alchemy state. Use force to delete everything in the bucket`,
    );
  // Look at every key first. Only a bucket that passes is worth reading.
  const checks = yield* Effect.forEach(keys, (key) => {
    const check = stateCheck(key, prefix);
    return check ? Effect.succeed({ key, check }) : Effect.fail(foreign(key));
  });
  const now = yield* Clock.currentTimeMillis;
  yield* Effect.forEach(
    checks,
    ({ key, check }) =>
      Effect.gen(function* () {
        const object = yield* optional(c.oss(bucketName, "GET", {}, { key }));
        if (!object) return;
        if (!check(object.text)) return yield* foreign(key);
        if (isHeld(key, object.text, now))
          return yield* invalid(
            `A deployment holds the lease ${key} in state bucket ${bucketName}. Wait for it, or use force`,
          );
      }),
    { concurrency: 8, discard: true },
  );
});

/**
 * Delete the state and then its bucket. Everything Alchemy still tracks there
 * becomes unmanaged, so destroy the stacks first.
 *
 * The call deletes nothing unless `bootstrap` or `autoBootstrap` set the bucket
 * up for this prefix, every object in it is state, and no deployment is writing.
 * An empty bucket needs the record of `bootstrap` too. `force: true` skips those
 * checks and empties the bucket. A missing bucket is not an error.
 */
export const teardownStateBucket = Effect.fn("Aliyun.Alchemist.teardownStateBucket")(function* (
  options: StateBucketOptions & {
    /** Delete every object in the bucket, whatever it is. @default false */
    force?: boolean;
  } = {},
) {
  const force = isForced(options);
  const { c, location } = yield* locate(options);
  const { bucketName, prefix } = location;
  const result: TeardownResult = { deleted: [] };
  if (!(yield* inspect(c, location))) return result;
  if (!force && !(yield* isOwned(c, bucketName, prefix)))
    return yield* invalid(
      `Nothing records that ${bucketName} is a state bucket${prefix ? " for prefix " + prefix : ""}. Run bootstrap first if it is, or use force to delete everything in the bucket`,
    );
  const keys = yield* c.list(bucketName, "");
  if (!force) yield* assertOnlyState(c, location, keys);
  // The record goes last, so a teardown that stops halfway can run again.
  const record = folderOf(prefix) + OWNERSHIP_FILE;
  const state = keys.filter((key) => key !== record);
  yield* c.remove(bucketName, state);
  if (state.length) result.deleted.push(`oss://${bucketName}/ (${state.length} objects)`);
  if (state.length < keys.length) yield* c.remove(bucketName, [record]);
  yield* optional(c.oss(bucketName, "DELETE")).pipe(
    Effect.tapError(() =>
      state.length < keys.length ? Effect.ignore(claim(c, bucketName, prefix)) : Effect.void,
    ),
    Effect.catchIf(
      (e) => e instanceof AliyunConflictError,
      () =>
        Effect.fail(
          invalid(`State bucket ${bucketName} is not empty. Another writer or old versions remain`),
        ),
    ),
  );
  result.deleted.push(`oss://${bucketName}`);
  return result;
});

/** Report whether the state bucket exists, what it holds and how it is protected. It writes nothing. */
export const stateStoreStatus = Effect.fn("Aliyun.Alchemist.stateStoreStatus")(function* (
  options: StateBucketOptions = {},
) {
  const { c, location } = yield* locate(options);
  const { bucketName, prefix } = location;
  const bucket = yield* inspect(c, location);
  const status: StateStoreStatus = {
    store: "oss",
    location,
    exists: false,
    owned: false,
    initialized: false,
    objects: 0,
    mutexes: 0,
    versioning: "Disabled",
    encryption: "None",
    blockPublicAccess: false,
  };
  if (!bucket) return status;
  const root = folderOf(prefix);
  const keys = (yield* c.list(bucketName, root)).filter(
    (key) => !key.startsWith(MUTEX_PREFIX) && key !== root + OWNERSHIP_FILE,
  );
  const mutexes = yield* c.list(bucketName, MUTEX_PREFIX);
  const block = yield* optional(c.oss(bucketName, "GET", { publicAccessBlock: "" }));
  const algorithm = bucket.ServerSideEncryptionRule?.SSEAlgorithm;
  const report: StateStoreStatus = {
    ...status,
    exists: true,
    owned: yield* isOwned(c, bucketName, prefix),
    initialized: keys.includes(root + STORE_FORMAT_FILE),
    objects: keys.length,
    mutexes: mutexes.length,
    versioning:
      bucket.Versioning === "Enabled" || bucket.Versioning === "Suspended"
        ? bucket.Versioning
        : "Disabled",
    encryption:
      algorithm === undefined || algorithm === "None"
        ? "None"
        : algorithm === "AES256" || algorithm === "KMS"
          ? algorithm
          : "Other",
    blockPublicAccess: block
      ? (yield* decode(access, block.text, true)).PublicAccessBlockConfiguration.BlockPublicAccess
      : false,
  };
  return report;
});

/** Set up, inspect and remove the OSS state store. */
export const stateLifecycle = {
  bootstrap: bootstrapStateBucket,
  teardown: teardownStateBucket,
  status: stateStoreStatus,
};
