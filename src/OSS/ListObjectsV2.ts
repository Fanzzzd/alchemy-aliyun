import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { BucketTarget } from "./BindingHttp.js";

export interface ListObjectsV2Request {
  prefix?: string;
  /** Group keys that share the part between the prefix and this character. */
  delimiter?: string;
  /** Keys per page, 1 to 1000. @default 100 */
  maxKeys?: number;
  /** Start after this key, in alphabetical order. */
  startAfter?: string;
  /** `nextContinuationToken` of the previous page. */
  continuationToken?: string;
}
export interface ListedObject {
  key: string;
  etag: string;
  /** Size in bytes. */
  size: number;
  lastModified: string;
  storageClass: string;
}
export interface ListObjectsV2Result {
  contents: ListedObject[];
  /** Prefixes grouped by `delimiter`. */
  commonPrefixes: string[];
  isTruncated: boolean;
  /** Set when there is another page. */
  nextContinuationToken?: string;
}

/**
 * List one page of a bucket's keys. It grants `oss:ListObjects` on the bucket
 * and no access to the objects themselves.
 */
export interface ListObjectsV2 extends Binding.Service<
  ListObjectsV2,
  "Aliyun.OSS.ListObjectsV2",
  (
    bucket: BucketTarget,
  ) => Effect.Effect<
    (request?: ListObjectsV2Request) => Effect.Effect<ListObjectsV2Result, AliyunError>
  >
> {}
export const ListObjectsV2 = Binding.Service<ListObjectsV2>("Aliyun.OSS.ListObjectsV2");
