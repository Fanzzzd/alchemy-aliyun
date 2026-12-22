import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved } from "alchemy/Diff";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { z } from "zod";
import { checked, invalid } from "../Errors.js";
import { optional, provider, replacement } from "../Lifecycle.js";
import type { Client } from "../Protocol/client.js";
import {
  actionSchema,
  checkDocument,
  conditionSchema,
  documentOf,
  effectSchema,
  resourceSchema,
  stringSet,
} from "../RAM/documentSchema.js";
import {
  canonicalizePolicyDocument,
  normalizePolicyDocument,
  type RamPolicyStatement,
} from "../RAM/PolicyDocument.js";
import type { AliyunRegion } from "../Region.js";

/** One statement of a bucket policy. It names who may act, unlike a RAM policy. */
export interface BucketPolicyStatement extends RamPolicyStatement {
  /** Account IDs, RAM user IDs, assumed-role names such as `arn:sts::<account>:assumed-role/<role>/*`, or `*`. */
  Principal: string | readonly string[];
}
export interface BucketPolicyDocument {
  Version: "1";
  Statement: readonly BucketPolicyStatement[];
}
export interface BucketPolicyProps {
  /** Bucket name. Changing it replaces the policy. */
  bucket: string;
  region?: AliyunRegion;
  policy: BucketPolicyDocument;
}
export interface BucketPolicyAttributes {
  bucket: string;
  region: string;
  /** The policy in canonical form. */
  policy: BucketPolicyDocument;
}
/**
 * The access policy of a bucket. A bucket has at most one, so this resource owns
 * all of it. Order and array form do not count as a change.
 *
 * ```ts
 * yield* Aliyun.OSS.BucketPolicy("PartnerRead", {
 *   bucket: bucket.bucketName,
 *   policy: {
 *     Version: "1",
 *     Statement: [
 *       {
 *         Effect: "Allow",
 *         Principal: "1234567890123456",
 *         Action: "oss:GetObject",
 *         Resource: "acs:oss:*:*:my-bucket/exports/*",
 *       },
 *     ],
 *   },
 * });
 * ```
 */
export type BucketPolicy = Resource<
  "Aliyun.OSS.BucketPolicy",
  BucketPolicyProps,
  BucketPolicyAttributes
>;
export const BucketPolicy = Resource<BucketPolicy>("Aliyun.OSS.BucketPolicy");

const schema = documentOf(
  z.strictObject({
    Effect: effectSchema,
    Principal: stringSet,
    Action: actionSchema,
    Resource: resourceSchema,
    Condition: conditionSchema.optional(),
  }),
);
const read = Effect.fn(function* (c: Client, bucket: string) {
  const row = yield* optional(c.oss(bucket, "GET", { policy: "" }));
  if (!row?.text) return;
  const policy = yield* checked(() =>
    normalizePolicyDocument(JSON.parse(row.text) as BucketPolicyDocument),
  );
  return { bucket, region: c.region, policy };
});
export const bucketPolicyProvider = provider(BucketPolicy, (client) => ({
  stables: ["bucket", "region"],
  diff: ({ olds, news, output }) =>
    Effect.gen(function* () {
      const diff = yield* replacement<BucketPolicyProps>({ client, olds, news, output }, [
        "bucket",
      ]);
      if (diff || !output || !isResolved<BucketPolicyProps>(news)) return diff;
      const same =
        canonicalizePolicyDocument(olds.policy) === canonicalizePolicyDocument(news.policy);
      return { action: same ? "noop" : "update" } as const;
    }),
  read: ({ olds, output }) =>
    Effect.gen(function* () {
      const target = output ?? olds;
      if (!target?.bucket) return;
      const live = yield* read(yield* client(target.region), target.bucket);
      return live && !output ? Unowned(live) : live;
    }),
  reconcile: ({ news }) =>
    Effect.gen(function* () {
      const policy = yield* checked(() =>
        canonicalizePolicyDocument(checkDocument(schema, news.policy, "OSS bucket policy")),
      );
      const c = yield* client(news.region);
      yield* c.oss(
        news.bucket,
        "PUT",
        { policy: "" },
        { body: policy, contentType: "application/json" },
      );
      return (
        (yield* read(c, news.bucket)) ?? (yield* invalid("OSS bucket policy missing after write"))
      );
    }),
  delete: ({ output }) =>
    client(output.region).pipe(
      Effect.flatMap((c) => optional(c.oss(output.bucket, "DELETE", { policy: "" }))),
      Effect.asVoid,
    ),
}));
