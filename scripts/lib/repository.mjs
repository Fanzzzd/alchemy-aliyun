// What the audits share: reading the repository and reporting problems. Every
// audit is a function from text to a list of problems, so a test can hand it a
// changed copy of the repository and see it fail.
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const importBuilt = (path) => import(pathToFileURL(resolve(repoRoot, path)).href);

/** Read every file under `directory` that ends in `suffix`, by POSIX path from the root. */
export function readTree(directory, suffix) {
  const files = {};
  const visit = (path) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) visit(child);
      else if (entry.name.endsWith(suffix))
        files[relative(repoRoot, child).split(sep).join("/")] = readFileSync(child, "utf8");
    }
  };
  visit(resolve(repoRoot, directory));
  return files;
}
export const readManifest = () =>
  JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8"));

const COMMENT_OR_STRING =
  /("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\.|[^`\\])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;
/** Blank out comments. Every other character keeps its line and column. */
export const withoutComments = (text) =>
  text.replace(COMMENT_OR_STRING, (match, string) => string ?? match.replace(/[^\n]/g, " "));
export const lineOf = (text, index) => text.slice(0, index).split("\n").length;

/** Whether `package.json#exports` offers `subpath` with types and code at `target`. */
export function exportProblem(exports, subpath, target) {
  const entry = exports[subpath];
  if (!entry) return `package.json#exports has no "${subpath}"`;
  const expected = { types: `./dist/${target}.d.ts`, import: `./dist/${target}.js` };
  for (const [condition, path] of Object.entries(expected))
    if (entry[condition] !== path)
      return `package.json#exports["${subpath}"].${condition} is ${entry[condition]}, expected ${path}`;
}

/** Source files whose build is missing or older. An audit of such a build would prove nothing. */
const unbuilt = () =>
  Object.keys(readTree("src", ".ts")).filter((path) => {
    const built = resolve(repoRoot, path.replace(/^src/, "dist").replace(/\.ts$/, ".js"));
    return (
      !existsSync(built) || statSync(built).mtimeMs < statSync(resolve(repoRoot, path)).mtimeMs
    );
  });
/**
 * Run an audit as a command: print what it found and exit with 1 when that is a
 * problem. Node resolves links in `meta.url` but not in `argv`, so compare real
 * paths, or a linked checkout would skip the audit and succeed.
 */
export async function main(meta, name, audit) {
  const script = process.argv[1];
  if (!script || pathToFileURL(realpathSync(script)).href !== meta.url) return;
  const stale = unbuilt();
  const { problems, summary } = stale.length
    ? { problems: stale.map((path) => `${path} changed after the build. Run \`pnpm build\` first`) }
    : await audit();
  if (problems.length) {
    console.error(`${name}: ${problems.length} problem(s):\n  ${problems.join("\n  ")}`);
    process.exit(1);
  }
  console.log(`${name}: ${summary}`);
}
