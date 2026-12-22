// Runs the bindings of the built package without a cloud, to see what they ask
// for. The audits check the result and not the source, so a grant that is
// computed somewhere else shows like any other.
import { Self } from "alchemy/Self";
import { Effect } from "effect";

/** The bucket, function or other target a binding is evaluated for. */
export const TARGET = "audit-target";
/** The project of a logstore, which its grants also have to name. */
export const PROJECT = "audit-project";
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
 * One way to call a binding, and what it then asks for. `count` is the number of
 * arguments. A call with only the targets has `omitted`, and one that has
 * `undefined` in the place of its options has no `options`.
 * @typedef {{ options?: Options, omitted?: true, count: number, statements: any[] }} Case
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
 * options: a target has a `…Name` or an ID, and that is {@link TARGET}.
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
      return name === "projectName" ? PROJECT : named(name) ? TARGET : options[name];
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
 * @param {any} layer Its implementation.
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
  await Effect.runPromise(
    binding(...args.map((a) => a?.value)).pipe(
      Effect.provide(layer),
      Effect.provideService(Self, host),
    ),
  );
  return { statements, args };
}
/**
 * What a binding asks for in every combination of its options, with `undefined`
 * in their place, and with the targets as its only arguments. An option is
 * whatever the binding reads from an argument that names no target.
 * @param {any} binding
 * @param {any} layer
 * @returns {Promise<Case[]>}
 */
export async function evaluateBinding(binding, layer) {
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

  /** @param {...(Options | undefined)} rest What follows the targets. */
  const call = async (...rest) => {
    const given = [...Array.from({ length: targets }, () => ({})), ...rest];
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
