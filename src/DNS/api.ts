import type { Input } from "alchemy/Input";
import { normalizeDnsName as normalize } from "alchemy/DNS/Adapter";
import { isResource } from "alchemy/Resource";
import { Effect } from "effect";
import * as AliyunBindings from "../AliyunBindings.js";
import { alidnsArn } from "../Arn.js";
import { attribute, labelOf } from "../BindingSupport.js";
import { invalid } from "../Errors.js";
import type { Domain } from "./Domain.js";

/** A domain outside the stack, or one a running function knows by name. */
export interface DomainRef {
  domainName: string;
  /**
   * Its ACS resource name, `acs:alidns::<account>:domain/<name>`. Without it a grant covers
   * this name in any account. No other text, domain or account is taken.
   */
  arn?: string;
}
/** What a DNS binding works on. */
export type DomainTarget = Domain | DomainRef;
export const domainLabel = (domain: DomainTarget) =>
  labelOf<DomainRef>(domain, (ref) => ref.arn ?? ref.domainName);
export const domainArn = (domain: DomainTarget): Input<string> =>
  domain.arn ?? alidnsArn("*", "domain/" + normalize(String(domain.domainName)));

/** The ACS resource name of one domain. DNS has no region, so that field is empty. */
const DOMAIN_ARN = /^acs:alidns::(\d+):domain\/([^/*?\s]+)$/;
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
    const name = normalize(yield* domainName);
    const arn = yield* reference;
    const [, accountId, granted] = arn === undefined ? [] : (DOMAIN_ARN.exec(arn) ?? []);
    if (arn !== undefined && granted === undefined)
      return yield* invalid(
        `${JSON.stringify(arn)} is not the arn of a domain, which is acs:alidns::<account>:domain/<name>`,
      );
    if (granted !== undefined && normalize(granted) !== name)
      return yield* invalid(`The domain ${name} and the arn ${arn} are not the same domain`);
    const c = yield* resolve();
    if (accountId !== undefined && accountId !== (yield* c.accountId))
      return yield* invalid(`The arn ${arn} is not in the account of the caller`);
    return { c, domainName: name };
  });
});
