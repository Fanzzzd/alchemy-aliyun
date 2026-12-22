import type { Input } from "alchemy/Input";
import * as Output from "alchemy/Output";
import { normalizeDnsName as normalize } from "alchemy/DNS/Adapter";
import { isResource } from "alchemy/Resource";
import { Effect } from "effect";
import { z } from "zod";
import * as AliyunBindings from "../AliyunBindings.js";
import { alidnsArn } from "../Arn.js";
import { attribute, deployAccount, labelOf } from "../BindingSupport.js";
import { checked, invalid } from "../Errors.js";
import type { Domain } from "./Domain.js";

/** A domain outside the stack, or one a running function knows by name. */
export interface DomainRef {
  /** The domain in full, such as `example.com`. A wildcard is no domain. */
  domainName: string;
  /**
   * Its ACS resource name, `acs:alidns::<account>:domain/<name>`. Without it a grant covers
   * this name in the account that deploys. No other text, domain or account is taken.
   */
  arn?: string;
}
/** What a DNS binding works on. */
export type DomainTarget = Domain | DomainRef;

/**
 * The one spelling of a domain name that Alibaba Cloud DNS uses. Throws `AliyunValidationError`
 * for everything that is not the full name of one domain, such as `*` or `*.example.com`.
 */
export const canonicalDomain = (domainName: unknown): string => {
  const name = typeof domainName === "string" ? normalize(domainName) : "";
  if (!z.hostname().safeParse(name).success || !name.includes(".") || name.endsWith("."))
    throw invalid(`Invalid domain name ${JSON.stringify(domainName)}`);
  return name;
};
/** The ACS resource name of one domain. DNS has no region, so that field is empty. */
const DOMAIN_ARN = /^acs:alidns::(\d+):domain\/([^/*?\s]+)$/;
/**
 * The name of a referenced domain, and its account if the reference has an `arn`. Throws
 * `AliyunValidationError` unless both of them name the same one domain.
 */
const parseReference = ({ domainName, arn }: DomainRef) => {
  const name = canonicalDomain(domainName);
  if (arn === undefined) return { name };
  const [, accountId, granted] = DOMAIN_ARN.exec(arn) ?? [];
  if (granted === undefined)
    throw invalid(
      `${JSON.stringify(arn)} is not the arn of a domain, which is acs:alidns::<account>:domain/<name>`,
    );
  if (normalize(granted) !== name)
    throw invalid(`The domain ${name} and the arn ${arn} are not the same domain`);
  return { name, accountId };
};

export const domainLabel = (domain: DomainTarget) =>
  labelOf<DomainRef>(domain, (ref) => ref.arn ?? ref.domainName);
/**
 * What a grant on a domain is for. A reference goes into a RAM policy, where a `*` would stand
 * for every domain, so this checks it first and throws `AliyunValidationError` for a wrong one.
 */
export const domainArn = (domain: DomainTarget): Input<string> => {
  if (isResource(domain)) return domain.arn;
  const { name, accountId } = parseReference(domain);
  const arnIn = (account: string) => alidnsArn(account, "domain/" + name);
  return accountId === undefined ? Output.map(deployAccount, arnIn) : arnIn(accountId);
};

/**
 * Get a client and the name of a domain at request time. The request names no account, so
 * one whose `arn` is in another would otherwise change a domain of the caller.
 */
export const connectDomain = Effect.fn(function* (domain: DomainTarget) {
  const domainName = yield* attribute<string>(domain.domainName);
  // The attributes of a resource agree with each other.
  const reference = yield* attribute<string | undefined>(
    isResource(domain) ? undefined : domain.arn,
  );
  const resolve = yield* AliyunBindings.makeClientResolver;
  return Effect.gen(function* () {
    const ref = { domainName: yield* domainName, arn: yield* reference };
    const { name, accountId } = yield* checked(() => parseReference(ref));
    const c = yield* resolve();
    if (accountId !== undefined && accountId !== (yield* c.accountId))
      return yield* invalid(`The arn ${ref.arn} is not in the account of the caller`);
    return { c, domainName: name };
  });
});
