// Reading TypeScript for the audits. They work on the syntax tree and not on
// text, so a different spelling of the same code cannot pass or fail by accident.
import { parseAst } from "vitest/node";

/** @typedef {{ type: string, start: number, end: number, [field: string]: any }} Node */

const cache = new Map();
/** @param {string} text @returns {Node} */
export function parse(text) {
  let tree = cache.get(text);
  if (!tree) cache.set(text, (tree = parseAst(text, { lang: "ts" })));
  return tree;
}
/** Direct children of a node. @param {Node} node @returns {Node[]} */
const children = (node) =>
  Object.values(node).flatMap((value) =>
    (Array.isArray(value) ? value : [value]).filter((v) => v && typeof v.type === "string"),
  );
/**
 * Call `visit` for a node and everything below it, with the nodes around it from
 * the outside in. A `visit` that returns false skips what is below.
 * @param {Node} node
 * @param {(node: Node, ancestors: Node[]) => boolean | void} visit
 * @param {Node[]} [ancestors]
 */
export function walk(node, visit, ancestors = []) {
  if (visit(node, ancestors) === false) return;
  const around = [...ancestors, node];
  for (const child of children(node)) walk(child, visit, around);
}
/** Every node below `node` that `test` accepts. @param {Node} node @param {(node: Node) => boolean} test */
export function find(node, test) {
  /** @type {Node[]} */
  const found = [];
  walk(node, (n) => void (test(n) && found.push(n)));
  return found;
}

const WRAPPERS = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
]);
/** The expression inside parentheses and type assertions. @param {Node} node @returns {Node} */
export const bare = (node) => (node && WRAPPERS.has(node.type) ? bare(node.expression) : node);
/** The value of a plain string literal. Anything computed is undefined. @param {Node} node */
export function stringOf(node) {
  const value = bare(node);
  if (value?.type === "Literal" && typeof value.value === "string") return value.value;
  if (value?.type === "TemplateLiteral" && !value.expressions.length)
    return value.quasis[0].value.cooked;
}
/** `a.b.c` as text, or undefined for anything else. @param {Node} node @returns {string | undefined} */
export function pathOf(node) {
  const value = bare(node);
  if (value?.type === "Identifier") return value.name;
  if (value?.type !== "MemberExpression" || value.computed) return;
  const object = pathOf(value.object);
  return object && `${object}.${value.property.name}`;
}
/** The name of an object property, or undefined when it is computed. @param {Node} property */
export const keyOf = (property) =>
  property.computed ? undefined : (property.key.name ?? String(property.key.value));
/** @param {string} text @param {Node} node */
export const lineAt = (text, node) => text.slice(0, node.start).split("\n").length;
/** @param {string} text @param {Node} node */
export const sourceOf = (text, node) => text.slice(node.start, node.end);

const TEST = /^(?:it|test)$/;
/** `it.each(table)` calls a function that takes the title, so look through that call. */
const headOf = (call) => pathOf(call.callee) ?? pathOf(bare(call.callee)?.callee);
/**
 * The tests of a file that run and check something: every `it` that is not
 * skipped, is not in a skipped `describe` and calls `expect`. Each comes with
 * the titles of the blocks around it and the paths (`OSS.GetObject`) that it and
 * the helpers it uses refer to.
 * @param {string} text
 */
export function activeTests(text) {
  const tree = parse(text);
  // What a name in this file stands for. Two helpers may share a name, so keep all.
  /** @type {Map<string, Node[]>} */
  const declared = new Map();
  walk(tree, (node) => {
    const name = node.id?.type === "Identifier" ? node.id.name : undefined;
    const body = node.type === "VariableDeclarator" ? node.init : node;
    if (name && body && /^(VariableDeclarator|FunctionDeclaration)$/.test(node.type))
      declared.set(name, [...(declared.get(name) ?? []), body]);
  });
  /** @param {Node} start */
  const pathsFrom = (start) => {
    const paths = new Set();
    const seen = new Set();
    const queue = [start];
    for (let node = queue.pop(); node; node = queue.pop())
      walk(node, (n) => {
        const path =
          n.type === "Identifier" || n.type === "MemberExpression" ? pathOf(n) : undefined;
        if (path) paths.add(path);
        if (n.type !== "Identifier" || seen.has(n.name)) return;
        seen.add(n.name);
        queue.push(...(declared.get(n.name) ?? []));
      });
    return paths;
  };
  const tests = [];
  walk(tree, (node, ancestors) => {
    if (node.type !== "CallExpression") return;
    const head = headOf(node) ?? "";
    const [name, ...modifiers] = head.split(".");
    if (modifiers.some((m) => /^(skip|todo|skipIf|runIf|fails)$/.test(m))) return false;
    if (!TEST.test(name) || !node.arguments.length) return;
    // The inner call of `it.each(table)(title, body)` is only the table.
    if (modifiers.includes("each") && pathOf(node.callee)) return;
    const paths = pathsFrom(node);
    if (![...paths].some((path) => /^expect(\.|$)/.test(path))) return false;
    const titles = ancestors.flatMap((a) =>
      a.type === "CallExpression" && /^describe(\.|$)/.test(headOf(a) ?? "")
        ? [stringOf(a.arguments[0]) ?? ""]
        : [],
    );
    tests.push({ titles, paths });
    return false;
  });
  return tests;
}
