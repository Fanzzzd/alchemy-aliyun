// Runs the bindings of the built package without a cloud, to see what they ask
// for. The audits check the result and not the source, so a grant that is
// computed somewhere else shows like any other.
import * as Output from "alchemy/Output";
import { Self } from "alchemy/Self";
import { Effect } from "effect";

/** The bucket, function or other target a binding is evaluated for. */
export const TARGET = "audit-target";
/** The same for a DNS binding, which refuses everything that is not a domain. */
export const DOMAIN = "audit-target.example";
/** The project of a logstore, which its grants also have to name. */
export const PROJECT = "audit-project";
/** The key that encrypts a secret, in the form of a target that has one. */
export const SECRET_KEY = "audit-secret-key";
/** Where a target is that says so. */
export const PLACE = { region: "audit-region", account: "1234567890" };
/** The account that deploys, which is not the one in {@link PLACE}. */
export const DEPLOYER = "9876543210";
/** References that are not to one domain. A grant for one of them would be for others, too. */
export const WRONG_DOMAINS = [
  { domainName: "*" },
  { domainName: "*.example" },
  { domainName: "" },
  { domainName: "*", arn: `acs:alidns::${PLACE.account}:domain/*` },
  { domainName: DOMAIN, arn: "*" },
  { domainName: DOMAIN, arn: `acs:alidns::${PLACE.account}:domain/*` },
  { domainName: DOMAIN, arn: `acs:alidns::*:domain/${DOMAIN}` },
  { domainName: DOMAIN, arn: `acs:alidns:*:${PLACE.account}:domain/${DOMAIN}` },
  { domainName: DOMAIN, arn: `acs:alidns::${PLACE.account}:domain/other.example` },
];
/** Fields that name a target. */
const NAMES_TARGET = /Name$|^(?:keyId|instanceId)$/;
const named = (name) => typeof name === "string" && NAMES_TARGET.test(name);
/**
 * The values an option is tried with, besides not being there. The last one is
 * what an untyped caller gets from an environment variable: text that is truthy.
 */
const VALUES = [undefined, false, true, "false"];

/** What Alchemy reads from every argument, to find the resources among them. */
const RESOURCE_MARKS = new Set(["Type", "LogicalId", "FQN"]);

/** @typedef {Record<string, unknown>} Options */
/**
 * A way to describe a target besides its name. `when` says so in a message, and `fields` is
 * what the target then holds: its resource name in {@link PLACE}, or a key in `encrypted`.
 * @typedef {{ when: string, fields: Options, placed?: boolean, encrypted?: boolean }} Form
 */
/**
 * One way to call a binding, and what it then asks for. `count` is the number of
 * arguments. A call with only the targets has `omitted`, and one that has
 * `undefined` in the place of its options has no `options`. A call with nothing but the
 * name of its targets has no `form`.
 * @typedef {{ form?: Form, options?: Options, omitted?: true, count: number, statements: any[] }} Case
 */

/** Every way to set `names`, or not to. @param {string[]} names @returns {Options[]} */
const combinations = (names) =>
  names.reduce(
    (all, name) =>
      all.flatMap((some) => [some, ...VALUES.map((value) => ({ ...some, [name]: value }))]),
    [{}],
  );

/**
 * An argument that remembers what was read from it, which tells a target from
 * options: a target has a `…Name` or an ID, and that is {@link TARGET} unless `options` say so.
 * @param {Options} options
 */
function argument(options) {
  const read = new Set();
  const see = (name) => {
    // Effect looks for marks of its own, such as "~effect/Effect".
    if (typeof name === "string" && !name.startsWith("~") && !RESOURCE_MARKS.has(name))
      read.add(name);
  };
  const value = new Proxy(options, {
    get(_, name) {
      see(name);
      if (Object.hasOwn(options, name) || !named(name)) return options[name];
      return name === "projectName" ? PROJECT : name === "domainName" ? DOMAIN : TARGET;
    },
    has(_, name) {
      see(name);
      return name in options;
    },
    getOwnPropertyDescriptor(_, name) {
      see(name);
      return Object.getOwnPropertyDescriptor(options, name);
    },
    ownKeys() {
      throw Error("it lists its options, so nobody can tell which ones there are");
    },
  });
  return { value, read };
}
const isTarget = ({ read }) => [...read].some(named);

/**
 * Bind to a function that runs as a RAM role, with exactly the arguments in `given`.
 * @param {any} binding The binding, as the package exports it.
 * @param {any} layer Its implementation, and the environment that deploys.
 * @param {(Options | undefined)[]} given What each argument holds, besides the name of a target.
 */
async function bindOnce(binding, layer, given) {
  const statements = [];
  const host = {
    Type: "Aliyun.FC.Function",
    LogicalId: "Audit",
    FQN: "Audit",
    Props: {},
    bind: () => (data) => Effect.sync(() => void statements.push(...(data.policyStatements ?? []))),
  };
  const args = given.map((options) => options && argument(options));
  // A grant may hold what only the deployment knows, such as its account.
  const evaluated = await Effect.runPromise(
    binding(...args.map((a) => a?.value)).pipe(
      Effect.andThen(Effect.suspend(() => Output.evaluate(statements, {}))),
      Effect.provide(layer),
      Effect.provideService(Self, host),
    ),
  );
  return { statements: evaluated, args };
}
/**
 * What a binding asks for with a target it has to refuse. Nothing is as it should be.
 * @param {any} binding @param {any} layer @param {Options[]} targets
 * @returns {Promise<{ target: Options, statements: any[] }[]>}
 */
export async function grantsOnWrong(binding, layer, targets) {
  const found = [];
  for (const target of targets) {
    const bound = await bindOnce(binding, layer, [target]).catch(() => undefined);
    if (bound) found.push({ target, statements: bound.statements });
  }
  return found;
}
/** What a target can hold besides its name. An audit that does not know a field cannot try it. */
const OF_TARGET = new Set(["region", "arn", "instanceArn", "encryptionKeyId"]);
/**
 * What a binding asks for in every combination of its options, with `undefined`
 * in their place, and with the targets as its only arguments. An option is
 * whatever the binding reads from an argument that names no target. All of that is
 * done with nothing but the names of the targets, and again in each of `forms`.
 * @param {any} binding
 * @param {any} layer
 * @param {Form[]} forms
 * @returns {Promise<Case[]>}
 */
export async function evaluateBinding(binding, layer, forms = []) {
  // More arguments than any binding takes. Those it ignores are never read.
  const { args } = await bindOnce(
    binding,
    layer,
    Array.from({ length: 6 }, () => ({})),
  );
  const targets = args.filter(isTarget).length;
  const after = args.slice(targets + 1);
  if (!targets || !args.slice(0, targets).every(isTarget) || after.some((a) => a.read.size > 0))
    throw Error("it takes other arguments than its targets and then its options");
  for (const { read } of args.slice(0, targets))
    for (const name of read)
      if (!named(name) && !OF_TARGET.has(name))
        throw Error(`it reads ${name} from a target, which scripts/lib/bindings.mjs does not know`);

  const cases = [];
  for (const form of [undefined, ...forms])
    for (const found of await evaluateForm(binding, layer, targets, form?.fields ?? {}))
      cases.push(form ? { form, ...found } : found);
  return cases;
}
/** The same for targets that all hold `fields`. */
async function evaluateForm(binding, layer, targets, fields) {
  /** @param {...(Options | undefined)} rest What follows the targets. */
  const call = async (...rest) => {
    const given = [...Array.from({ length: targets }, () => ({ ...fields })), ...rest];
    const { statements, args: used } = await bindOnce(binding, layer, given);
    return { count: given.length, statements, read: used[targets]?.read ?? [] };
  };
  let known = [];
  for (;;) {
    const cases = [];
    const seen = new Set(known);
    for (const options of combinations(known)) {
      const { read, ...result } = await call(options);
      cases.push({ options, ...result });
      for (const name of read) seen.add(name);
    }
    // One option may make a binding read another one.
    if (seen.size > known.length) {
      known = [...seen];
      continue;
    }
    const { read: _, ...omitted } = await call();
    const { read: __, ...none } = await call(undefined);
    return [...cases, { omitted: true, ...omitted }, none];
  }
}
