import { Unowned } from "alchemy/AdoptPolicy";
import { normalizeDnsName as normalize } from "alchemy/DNS/Adapter";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { z } from "zod";
import { alidnsArn } from "../Arn.js";
import { invalid } from "../Errors.js";
import { optional, provider, replacement } from "../Lifecycle.js";
import { readBack } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";

export interface DomainProps {
  /** The domain, such as `example.com`. Changing it replaces the resource. */
  domainName: string;
  /**
   * Let a deletion also remove the records that are still in the domain. Without it such a
   * deletion fails. @default false
   */
  forceDestroy?: boolean;
}
export interface DomainAttributes {
  domainName: string;
  /** The ID that Alibaba Cloud DNS gave the domain when it was added. */
  domainId: string;
  /** `acs:alidns::<account>:domain/<name>`, for policies. */
  arn: string;
  /** The name servers that the registrar of the domain has to point to. */
  dnsServers: string[];
}
/**
 * A domain that Alibaba Cloud DNS answers for. It does not register the domain:
 *
 * ```ts
 * const domain = yield* Aliyun.DNS.Domain("Zone", { domainName: "example.com" });
 * yield* Aliyun.DNS.Record("Www", {
 *   zone: domain.domainName,
 *   name: "www.example.com",
 *   type: "A",
 *   value: "192.0.2.10",
 * });
 * ```
 *
 * One that is in the account already is only taken over with `--adopt`.
 */
export type Domain = Resource<"Aliyun.DNS.Domain", DomainProps, DomainAttributes>;
export const Domain = Resource<Domain>("Aliyun.DNS.Domain");

const schema = z.object({
  DomainId: z.string(),
  DomainName: z.string(),
  DnsServers: z.object({ DnsServer: z.array(z.string()) }).nullish(),
});
const get = Effect.fn(function* (c: Client, domainName: string) {
  const row = yield* optional(
    c.rpc("alidns", "DescribeDomainInfo", { DomainName: domainName }, schema),
  );
  if (!row) return;
  const name = normalize(row.DomainName);
  return {
    domainName: name,
    domainId: row.DomainId,
    arn: alidnsArn(yield* c.accountId, "domain/" + name),
    dnsServers: row.DnsServers?.DnsServer ?? [],
  };
});

export const domainProvider = provider(Domain, (client) => ({
  stables: ["domainName", "domainId", "arn"],
  diff: ({ olds, news, output }) =>
    replacement<DomainProps>({ client, olds, news, output, normalizeIdentity: normalize }, [
      "domainName",
    ]),
  read: ({ olds, output }) =>
    Effect.gen(function* () {
      const domainName = output?.domainName ?? olds?.domainName;
      if (!domainName) return;
      const live = yield* get(yield* client(), normalize(domainName));
      return live && !output ? Unowned(live) : live;
    }),
  reconcile: ({ news, output }) =>
    Effect.gen(function* () {
      const c = yield* client();
      const domainName = normalize(news.domainName);
      if (!z.hostname().safeParse(domainName).success || !domainName.includes("."))
        return yield* invalid(`Invalid domain name ${JSON.stringify(news.domainName)}`);
      // One that is there already makes this fail, so nothing is taken over by accident.
      if (!output) yield* c.rpc("alidns", "AddDomain", { DomainName: domainName }, z.unknown());
      const live = yield* readBack(c, "DNS domain " + domainName, get(c, domainName));
      if (output && live.domainId !== output.domainId) return yield* replaced(domainName);
      return live;
    }),
  delete: ({ olds, output }) =>
    Effect.gen(function* () {
      const c = yield* client();
      const { domainName, domainId } = output;
      const live = yield* get(c, domainName);
      if (!live) return;
      if (live.domainId !== domainId) return yield* replaced(domainName);
      if (olds.forceDestroy !== true) {
        const { TotalCount } = yield* c.rpc(
          "alidns",
          "DescribeDomainRecords",
          { DomainName: domainName, PageNumber: 1, PageSize: 1 },
          z.object({ TotalCount: z.coerce.number() }),
        );
        if (TotalCount > 0)
          return yield* invalid(
            `The domain ${domainName} still has ${TotalCount} DNS records. Deploy forceDestroy: true before you delete it together with them`,
          );
      }
      yield* optional(c.rpc("alidns", "DeleteDomain", { DomainName: domainName }, z.unknown()));
    }),
}));
/** Somebody deleted the domain and added it again. The new one is not this resource. */
const replaced = (domainName: string) =>
  invalid(
    `Somebody else added the domain ${domainName} again. Adopt it, or remove this resource from the state`,
  );
