// Runs the bindings of the built package without a cloud, to see what they ask
// for. The audits check the result and not the source, so a grant that is
// computed somewhere else shows like any other.
import { Self } from "alchemy/Self";
import { Effect } from "effect";

/** The bucket, function or other target a binding is evaluated for. */
export const TARGET = "audit-target";

/**
 * An argument that fits whatever a binding expects. Every `…Name` is
 * {@link TARGET}, the options in `enabled` are true, and the rest is undefined.
 * It remembers what was read from it, which tells a target from options.
 * @param {ReadonlySet<string>} enabled
 */
function argument(enabled) {
  const read = new Set();
  const value = new Proxy(
    {},
    {
      get(_, name) {
        if (typeof name !== "string") return;
        read.add(name);
        if (name.endsWith("Name")) return TARGET;
        return enabled.has(name) || undefined;
      },
    },
  );
  return { value, read };
}
/** Every combination of `names`. @param {string[]} names @returns {string[][]} */
const subsets = (names) =>
  names.reduce((all, name) => [...all, ...all.map((some) => [...some, name])], [[]]);

/**
 * Bind to a function that runs as a RAM role, and return the statements it is given.
 * @param {any} binding The binding, as the package exports it.
 * @param {any} layer Its implementation.
 * @param {ReadonlySet<string>} enabled
 */
async function bindOnce(binding, layer, enabled) {
  const statements = [];
  const host = {
    Type: "Aliyun.FC.Function",
    LogicalId: "Audit",
    FQN: "Audit",
    Props: {},
    bind: () => (data) => Effect.sync(() => void statements.push(...(data.policyStatements ?? []))),
  };
  // More arguments than any binding takes. Those it ignores are never read.
  const args = Array.from({ length: 6 }, () => argument(enabled));
  await Effect.runPromise(
    binding(...args.map((a) => a.value)).pipe(
      Effect.provide(layer),
      Effect.provideService(Self, host),
    ),
  );
  const options = args
    .filter(({ read }) => ![...read].some((name) => name.endsWith("Name")))
    .flatMap(({ read }) => [...read]);
  return { statements, options: [...new Set(options)] };
}
/**
 * What a binding asks for, for every combination of its options. An option is
 * whatever the binding reads from an argument that names no target.
 * @param {any} binding
 * @param {any} layer
 * @returns {Promise<{ options: string[], statements: any[] }[]>}
 */
export async function evaluateBinding(binding, layer) {
  let known = [];
  for (;;) {
    const cases = [];
    const seen = new Set(known);
    for (const options of subsets(known)) {
      const result = await bindOnce(binding, layer, new Set(options));
      cases.push({ options, statements: result.statements });
      for (const name of result.options) seen.add(name);
    }
    // One option may make a binding read another one.
    if (seen.size === known.length) return cases;
    known = [...seen];
  }
}
