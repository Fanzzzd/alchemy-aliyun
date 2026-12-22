import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { DomainTarget } from "./api.js";

/** Which records to list. Every field that is given has to match exactly. */
export interface DescribeDomainRecordsRequest {
  /** The part of the name before the domain, such as `www`, or `@` for the domain itself. */
  rr?: string;
  /** Such as `A` or `CNAME`. */
  type?: string;
  value?: string;
  /** The line of the resolver, such as `default`. */
  line?: string;
  status?: "Enable" | "Disable";
  /** @default 1 */
  pageNumber?: number;
  /** At most 500. @default 100 */
  pageSize?: number;
}
export interface DomainRecord {
  recordId: string;
  rr: string;
  type: string;
  value: string;
  ttl: number;
  line: string;
  /** Only an `MX` record has one. */
  priority?: number;
  enabled: boolean;
}
export interface DescribeDomainRecordsResult {
  records: DomainRecord[];
  /** How many records match on all pages together. */
  totalCount: number;
  pageNumber: number;
  pageSize: number;
}
/**
 * List the records of a domain. It grants `alidns:DescribeDomainRecords` on that domain
 * alone.
 *
 * ```ts
 * const list = yield* Aliyun.DNS.DescribeDomainRecords(domain);
 * const { records } = yield* list({ rr: "_acme-challenge", type: "TXT" });
 * ```
 */
export interface DescribeDomainRecords extends Binding.Service<
  DescribeDomainRecords,
  "Aliyun.DNS.DescribeDomainRecords",
  (
    domain: DomainTarget,
  ) => Effect.Effect<
    (
      request?: DescribeDomainRecordsRequest,
    ) => Effect.Effect<DescribeDomainRecordsResult, AliyunError>
  >
> {}
export const DescribeDomainRecords = Binding.Service<DescribeDomainRecords>(
  "Aliyun.DNS.DescribeDomainRecords",
);
