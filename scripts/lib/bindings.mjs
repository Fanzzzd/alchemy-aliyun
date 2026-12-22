// Runs the bindings of the built package without a cloud, to see what they ask
// for. The audits check the result and not the source, so a grant that is
// computed somewhere else shows like any other.
import { Self } from "alchemy/Self";
import { Effect } from "effect";

/** The bucket, function or other target a binding is evaluated for. */
export const TARGET = "audit-target";
/**
 * The values an option is tried with, besides not being there. The last one is
 * what an untyped caller gets from an environment variable: text that is truthy.
 */
const VALUES = [undefined, false, true, "false"];

/** What Alchemy reads from every argument, to find the resources among them. */
const RESOURCE_MARKS = new Set(["Type", "LogicalId", "FQN"]);

/** @typedef {Record<string, unknown>} Options */
/**
 * One way to call a binding, and what it then asks for. Without `options` the
 * whole argument was left out.
 * @typedef {{ options?: Options, statements: any[] }} Case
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
 * options: a target has a `…Name`, and that is {@link TARGET}.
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
      return typeof name === "string" && name.endsWith("Name") ? TARGET : options[name];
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
const isTarget = ({ read }) => [...read].some((name) => name.endsWith("Name"));

/**
 * Bind to a function that runs as a RAM role.
 * @param {any} binding The binding, as the package exports it.
 * @param {any} layer Its implementation.
 * @param {(Options | undefined)[]} given The options at each place an argument can have.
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
 * What a binding asks for in every combination of its options, and without any.
 * An option is whatever the binding reads from an argument that names no target.
 * @param {any} binding
 * @param {any} layer
 * @returns {Promise<Case[]>}
 */
export async function evaluateBinding(binding, layer) {
  // More arguments than any binding takes. Those it ignores are never read.
  const places = Array.from({ length: 6 }, () => ({}));
  const { args } = await bindOnce(binding, layer, places);
  const takesOptions = args.map((a) => a.read.size > 0 && !isTarget(a));
  let known = [];
  for (;;) {
    const cases = [];
    const seen = new Set(known);
    for (const options of combinations(known)) {
      const result = await bindOnce(
        binding,
        layer,
        places.map((none, i) => (takesOptions[i] ? options : none)),
      );
      cases.push({ options, statements: result.statements });
      for (const a of result.args) if (!isTarget(a)) for (const name of a.read) seen.add(name);
    }
    // One option may make a binding read another one.
    if (seen.size > known.length) {
      known = [...seen];
      continue;
    }
    if (!known.length) return cases;
    const left = places.map((none, i) => (takesOptions[i] ? undefined : none));
    return [...cases, { statements: (await bindOnce(binding, layer, left)).statements }];
  }
}
