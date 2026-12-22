import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { DomainTarget } from "./api.js";

export interface AddDomainRecordRequest {
  /** The part of the name before the domain, such as `www`, or `@` for the domain itself. */
  rr: string;
  /** Such as `A` or `CNAME`. */
  type: string;
  value: string;
  /** In seconds, up to 86400. Less than 600 needs a paid edition of the domain. @default 600 */
  ttl?: number;
  /** The rank of an `MX` record, from 1 to 50. The lowest one comes first. @default 10 */
  priority?: number;
  /** The line of the resolver. @default "default" */
  line?: string;
}
export interface AddDomainRecordResult {
  recordId: string;
}
/**
 * Add a record to a domain. It grants `alidns:AddDomainRecord` on that domain alone.
 *
 * ```ts
 * const add = yield* Aliyun.DNS.AddDomainRecord(domain);
 * yield* add({ rr: "_acme-challenge", type: "TXT", value: token });
 * ```
 *
 * The API takes no token against repeats. After a failure with `uncertain: true`, list the
 * records before you add it again.
 */
export interface AddDomainRecord extends Binding.Service<
  AddDomainRecord,
  "Aliyun.DNS.AddDomainRecord",
  (
    domain: DomainTarget,
  ) => Effect.Effect<
    (request: AddDomainRecordRequest) => Effect.Effect<AddDomainRecordResult, AliyunError>
  >
> {}
export const AddDomainRecord = Binding.Service<AddDomainRecord>("Aliyun.DNS.AddDomainRecord");
