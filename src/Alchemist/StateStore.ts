import { STORE_FORMAT_FILE } from "alchemy/State/StoreFormat";
import { Effect } from "effect";
import { z } from "zod";
import { AliyunEnvironment } from "../Environment.js";
import { AliyunConflictError, invalid } from "../Errors.js";
import { optional } from "../Lifecycle.js";
import { configureBucket } from "../OSS/Bucket.js";
import type { Client } from "../Protocol/client.js";
import { decode } from "../Protocol/xml.js";
import {
  bucketObjects,
  MUTEX_PREFIX,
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
const folder = (prefix = "") => (prefix ? prefix.replace(/\/+$/, "") + "/" : "");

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
 * enforces create-only writes there, which the deployment lock depends on.
 */
export const bootstrapStateBucket = Effect.fn("Aliyun.Alchemist.bootstrapStateBucket")(function* (
  options: StateBucketOptions & {
    /** Apply the secure defaults to a bucket that already exists. @default false */
    force?: boolean;
  } = {},
) {
  const { c, location } = yield* locate(options);
  const { bucketName, prefix } = location;
  const existing = yield* inspect(c, location);
  if (existing?.Versioning)
    return yield* invalid(
      `State bucket ${bucketName} has versioning, so OSS ignores the create-only writes that lock state. Use another bucket`,
    );
  if (!existing || options.force) yield* configureBucket(c, bucketName, {}, !existing);
  yield* verifyConditions(bucketObjects(c, bucketName), prefix || "alchemy");
  const result: BootstrapResult = {
    status: !existing ? "created" : options.force ? "redeployed" : "adopted",
    store: "oss",
    location,
  };
  return result;
});

/**
 * Delete the state and then its bucket. Everything Alchemy still tracks there
 * becomes unmanaged, so destroy the stacks first.
 *
 * The call deletes nothing when the bucket holds objects outside the state, when
 * it does not look like a state bucket, or when a write is in progress. `force`
 * skips those checks and empties the bucket. A missing bucket is not an error.
 */
export const teardownStateBucket = Effect.fn("Aliyun.Alchemist.teardownStateBucket")(function* (
  options: StateBucketOptions & {
    /** Delete every object in the bucket, whatever it is. @default false */
    force?: boolean;
  } = {},
) {
  const { c, location } = yield* locate(options);
  const { bucketName } = location;
  const result: TeardownResult = { deleted: [] };
  if (!(yield* inspect(c, location))) return result;
  const keys = yield* c.list(bucketName, "");
  if (!options.force && keys.length) {
    const root = folder(location.prefix);
    if (keys.some((key) => key.startsWith(MUTEX_PREFIX)))
      return yield* invalid(
        `State bucket ${bucketName} has a write in progress or an abandoned mutex. Use force to delete it anyway`,
      );
    if (!keys.includes(root + STORE_FORMAT_FILE) || keys.some((key) => !key.startsWith(root)))
      return yield* invalid(
        `Bucket ${bucketName} holds objects that are not Alchemy state. Use force to delete them too`,
      );
  }
  yield* c.remove(bucketName, keys);
  if (keys.length) result.deleted.push(`oss://${bucketName}/ (${keys.length} objects)`);
  yield* optional(c.oss(bucketName, "DELETE")).pipe(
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
    initialized: false,
    objects: 0,
    mutexes: 0,
    versioning: "Disabled",
    encryption: "None",
    blockPublicAccess: false,
  };
  if (!bucket) return status;
  const root = folder(prefix);
  const keys = (yield* c.list(bucketName, root)).filter((key) => !key.startsWith(MUTEX_PREFIX));
  const mutexes = yield* c.list(bucketName, MUTEX_PREFIX);
  const block = yield* optional(c.oss(bucketName, "GET", { publicAccessBlock: "" }));
  const algorithm = bucket.ServerSideEncryptionRule?.SSEAlgorithm;
  const report: StateStoreStatus = {
    ...status,
    exists: true,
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
