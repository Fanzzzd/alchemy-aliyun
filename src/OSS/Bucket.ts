import { Resource } from "alchemy/Resource";
import { Unowned } from "alchemy/AdoptPolicy";
import { Effect } from "effect";
import { z } from "zod";
import { endpointHost, type AliyunRegion } from "../Region.js";
import { provider, optional, physical, replacement } from "../Lifecycle.js";
import { decode, element as el, many } from "../Protocol/xml.js";
import type { Client } from "../Protocol/client.js";
import { invalid } from "../Errors.js";

const acl = z.enum(["private", "public-read", "public-read-write"]);
const storage = z.enum(["Standard", "IA", "Archive", "ColdArchive", "DeepColdArchive"]);
const redundancy = z.enum(["LRS", "ZRS"]);
interface Cors {
  allowedOrigins: string[];
  allowedMethods: string[];
  allowedHeaders?: string[];
  exposeHeaders?: string[];
  maxAgeSeconds?: number;
}
interface Lifecycle {
  id: string;
  prefix: string;
  days: number;
  enabled?: boolean;
}
export interface BucketProps {
  bucketName?: string;
  region?: AliyunRegion;
  acl?: z.infer<typeof acl>;
  storageClass?: z.infer<typeof storage>;
  redundancyType?: z.infer<typeof redundancy>;
  blockPublicAccess?: boolean;
  encryption?: { sseAlgorithm: "AES256" | "KMS"; kmsKeyId?: string };
  cors?: Cors[];
  lifecycle?: Lifecycle[];
  tags?: Record<string, string>;
  forceDestroy?: boolean;
}
const identityDefaults = {
  storageClass: "Standard",
  redundancyType: "LRS",
} satisfies Pick<BucketProps, "storageClass" | "redundancyType">;
type Attributes = Required<Omit<BucketProps, "forceDestroy" | "encryption">> & {
  encryption: BucketProps["encryption"] | null;
  arn: string;
  publicEndpoint: string;
  internalEndpoint: string;
  s3Endpoint: string;
};
/**
 * A bucket of Object Storage Service. It is private, encrypted, and refuses public access
 * unless its props say otherwise.
 */
export type Bucket = Resource<"Aliyun.OSS.Bucket", BucketProps, Attributes>;
export const Bucket = Resource<Bucket>("Aliyun.OSS.Bucket");
const info = z.object({
  BucketInfo: z.object({
    Bucket: z.object({
      StorageClass: storage,
      DataRedundancyType: redundancy,
      AccessControlList: z.object({ Grant: acl }),
      Location: z.string(),
      ServerSideEncryptionRule: z
        .object({
          SSEAlgorithm: z.string(),
          KMSMasterKeyID: z.string().optional(),
        })
        .optional(),
    }),
  }),
});
const block = z.object({
  PublicAccessBlockConfiguration: z.object({
    BlockPublicAccess: z.stringbool(),
  }),
});
const emptyTags = z
  .string()
  .regex(/^\s*$/)
  .transform(() => []);
const tags = z.object({
  Tagging: z.union([
    emptyTags,
    z
      .object({
        TagSet: z.union([
          emptyTags,
          z
            .object({
              Tag: many(z.object({ Key: z.string(), Value: z.string() })),
            })
            .transform((set) => set.Tag),
        ]),
      })
      .transform((root) => root.TagSet),
  ]),
});
const cors = z.object({
  CORSConfiguration: z.object({
    CORSRule: many(
      z.object({
        AllowedOrigin: many(z.string()),
        AllowedMethod: many(z.string()),
        AllowedHeader: many(z.string()),
        ExposeHeader: many(z.string()),
        MaxAgeSeconds: z.coerce.number().optional(),
      }),
    ),
  }),
});
const lifecycle = z.object({
  LifecycleConfiguration: z.object({
    Rule: many(
      z.object({
        ID: z.string(),
        Status: z.string(),
        Prefix: z.string(),
        Expiration: z.object({ Days: z.coerce.number() }),
      }),
    ),
  }),
});
const repeat = (k: string, values: string[] = []) => values.map((v) => el(k, v)).join("");
export const configureBucket = Effect.fn(function* (
  c: Client,
  b: string,
  p: BucketProps,
  create: boolean,
) {
  const permission = p.acl ?? "private";
  if (permission !== "private" && p.blockPublicAccess !== false)
    return yield* invalid("Public ACL requires blockPublicAccess: false");
  if (create)
    yield* c.oss(
      b,
      "PUT",
      {},
      {
        headers: { "x-oss-acl": "private" },
        body:
          "<CreateBucketConfiguration>" +
          el("StorageClass", p.storageClass ?? identityDefaults.storageClass) +
          el("DataRedundancyType", p.redundancyType ?? identityDefaults.redundancyType) +
          "</CreateBucketConfiguration>",
      },
    );
  yield* c.oss(
    b,
    "PUT",
    { publicAccessBlock: "" },
    {
      body:
        "<PublicAccessBlockConfiguration>" +
        el("BlockPublicAccess", p.blockPublicAccess ?? true) +
        "</PublicAccessBlockConfiguration>",
    },
  );
  yield* c.oss(b, "PUT", { acl: "" }, { headers: { "x-oss-acl": permission } });
  yield* c.oss(
    b,
    "PUT",
    { encryption: "" },
    {
      body:
        "<ServerSideEncryptionRule><ApplyServerSideEncryptionByDefault>" +
        el("SSEAlgorithm", p.encryption?.sseAlgorithm ?? "AES256") +
        el("KMSMasterKeyID", p.encryption?.kmsKeyId) +
        "</ApplyServerSideEncryptionByDefault></ServerSideEncryptionRule>",
    },
  );
});
const readBucket = Effect.fn(function* (c: Client, bucketName: string) {
  const get = <T>(key: string, schema: z.ZodType<T>) =>
    optional(c.oss(bucketName, "GET", { [key]: "" })).pipe(
      Effect.flatMap((r) => (r ? decode(schema, r.text, true) : Effect.succeed(undefined))),
    );
  const data = (yield* get("bucketInfo", info))?.BucketInfo.Bucket;
  if (!data) return;
  const { region } = c;
  if (data.Location !== "oss-" + region) return yield* invalid("OSS bucket region mismatch");
  const access = yield* get("publicAccessBlock", block);
  const rules = yield* get("cors", cors);
  const expiry = yield* get("lifecycle", lifecycle);
  const labels = yield* get("tagging", tags);
  const encryption = data.ServerSideEncryptionRule;
  return {
    bucketName,
    region,
    arn: `acs:oss:${region}:${yield* c.accountId}:${bucketName}`,
    publicEndpoint: "https://" + endpointHost.oss(region, bucketName),
    internalEndpoint: "https://" + endpointHost.oss(region, bucketName, true),
    s3Endpoint: "https://" + endpointHost.oss(region, bucketName, true),
    acl: data.AccessControlList.Grant,
    blockPublicAccess: access?.PublicAccessBlockConfiguration.BlockPublicAccess ?? false,
    storageClass: data.StorageClass,
    redundancyType: data.DataRedundancyType,
    encryption:
      encryption?.SSEAlgorithm === "KMS" || encryption?.SSEAlgorithm === "AES256"
        ? {
            sseAlgorithm: encryption.SSEAlgorithm,
            kmsKeyId: encryption.KMSMasterKeyID,
          }
        : null,
    cors:
      rules?.CORSConfiguration.CORSRule.map((r) => ({
        allowedOrigins: r.AllowedOrigin,
        allowedMethods: r.AllowedMethod,
        allowedHeaders: r.AllowedHeader,
        exposeHeaders: r.ExposeHeader,
        maxAgeSeconds: r.MaxAgeSeconds,
      })) ?? [],
    lifecycle:
      expiry?.LifecycleConfiguration.Rule.map((r) => ({
        id: r.ID,
        prefix: r.Prefix,
        days: r.Expiration.Days,
        enabled: r.Status === "Enabled",
      })) ?? [],
    tags: Object.fromEntries((labels?.Tagging ?? []).map((t) => [t.Key, t.Value])),
  } satisfies Attributes;
});
export const bucketProvider = provider(Bucket, (client) => ({
  stables: ["bucketName", "region", "arn", "internalEndpoint", "publicEndpoint", "s3Endpoint"],
  diff: ({ olds, news, output }) =>
    replacement<BucketProps>({ client, olds, news, output, identityDefaults }, [
      "bucketName",
      "storageClass",
      "redundancyType",
    ]),
  read: ({ output, olds }) =>
    Effect.gen(function* () {
      const b = output?.bucketName ?? olds?.bucketName;
      if (!b) return;
      const found = yield* readBucket(yield* client(output?.region ?? olds?.region), b);
      return found && !output ? Unowned(found) : found;
    }),
  reconcile: ({ id, instanceId, news = {}, output }) =>
    Effect.gen(function* () {
      const c = yield* client(news.region),
        b = output?.bucketName ?? (yield* physical(id, instanceId, news.bucketName));
      yield* configureBucket(c, b, news, !output);
      const put = (key: string, body: string | undefined) =>
        body
          ? c.oss(b, "PUT", { [key]: "" }, { body })
          : optional(c.oss(b, "DELETE", { [key]: "" }));
      if (output || news.cors?.length)
        yield* put(
          "cors",
          news.cors?.length
            ? "<CORSConfiguration>" +
                news.cors
                  .map(
                    (r) =>
                      "<CORSRule>" +
                      repeat("AllowedOrigin", r.allowedOrigins) +
                      repeat("AllowedMethod", r.allowedMethods) +
                      repeat("AllowedHeader", r.allowedHeaders) +
                      repeat("ExposeHeader", r.exposeHeaders) +
                      el("MaxAgeSeconds", r.maxAgeSeconds) +
                      "</CORSRule>",
                  )
                  .join("") +
                "</CORSConfiguration>"
            : undefined,
        );
      if (output || news.lifecycle?.length)
        yield* put(
          "lifecycle",
          news.lifecycle?.length
            ? "<LifecycleConfiguration>" +
                news.lifecycle
                  .map(
                    (r) =>
                      "<Rule>" +
                      el("ID", r.id) +
                      el("Prefix", r.prefix) +
                      el("Status", r.enabled === false ? "Disabled" : "Enabled") +
                      "<Expiration>" +
                      el("Days", r.days) +
                      "</Expiration></Rule>",
                  )
                  .join("") +
                "</LifecycleConfiguration>"
            : undefined,
        );
      const labels = Object.entries(news.tags ?? {});
      if (output || labels.length)
        yield* put(
          "tagging",
          labels.length
            ? "<Tagging><TagSet>" +
                labels
                  .map(([k, v]) => "<Tag>" + el("Key", k) + el("Value", v) + "</Tag>")
                  .join("") +
                "</TagSet></Tagging>"
            : undefined,
        );
      return (yield* readBucket(c, b)) ?? (yield* invalid("Bucket missing after write"));
    }),
  delete: ({ output, olds }) =>
    optional(
      Effect.gen(function* () {
        const c = yield* client(output.region);
        if (olds?.forceDestroy === true)
          yield* c.remove(output.bucketName, yield* c.list(output.bucketName, ""));
        yield* c.oss(output.bucketName, "DELETE");
      }),
    ),
}));
