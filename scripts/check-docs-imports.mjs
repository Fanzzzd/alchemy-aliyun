// Verifies that every import from `alchemy-aliyun` (or a subpath) shown in
// README.md, CONTRIBUTING.md, docs/, and examples/ resolves against the built package
// exports and emitted declarations in dist/, and type-checks the `ts` blocks of
// the Markdown files as separate modules.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(resolve(repoRoot, "package.json"), "utf8"));
const pkgName = manifest.name;

function collectDtsExports(dtsPath, visited = new Set(), names = new Set()) {
  const canonical = resolve(dtsPath);
  if (visited.has(canonical)) return names;
  visited.add(canonical);

  const source = readFileSync(canonical, "utf8");

  // Named declarations: export [declare] (const|let|var|function|class|type|interface|enum) Name
  for (const [, name] of source.matchAll(
    /^export\s+(?:declare\s+)?(?:const|let|var|function|class|type|interface|enum)\s+(\w+)/gm,
  )) {
    names.add(name);
  }

  // Namespace re-exports: export * as Name from "./..."
  for (const [, alias] of source.matchAll(/^export\s+\*\s+as\s+(\w+)\s+from\s+["'][^"']+["']/gm)) {
    names.add(alias);
  }

  // Explicit export lists: export [type] { a, b as c } [from "..."]
  for (const [, list] of source.matchAll(/^export\s+(?:type\s+)?\{([^}]*)\}/gm)) {
    for (const part of list.split(",")) {
      const cleaned = part.trim().replace(/^type\s+/, "");
      if (!cleaned) continue;
      const exported = cleaned
        .split(/\s+as\s+/)
        .pop()
        ?.trim();
      if (exported) names.add(exported);
    }
  }

  // Star re-exports: export * from "./file.js"
  for (const [, rel] of source.matchAll(/^export\s+\*\s+from\s+["'](\.[^"']+)["']/gm)) {
    const targetJs = resolve(dirname(canonical), rel);
    const targetDts = targetJs.replace(/\.js$/, ".d.ts");
    collectDtsExports(targetDts, visited, names);
  }

  return names;
}

const exportEntries = new Map();
for (const [subpath, target] of Object.entries(manifest.exports ?? {})) {
  const specifier = subpath === "." ? pkgName : `${pkgName}/${subpath.slice(2)}`;
  if (typeof target === "object" && target !== null) {
    const names = collectDtsExports(resolve(repoRoot, target.types));
    const runtime = await import(pathToFileURL(resolve(repoRoot, target.import)).href);
    for (const key of Object.keys(runtime)) names.add(key);
    exportEntries.set(specifier, names);
  } else {
    exportEntries.set(specifier, new Set());
  }
}

function walkFiles(dir, files = []) {
  try {
    if (!statSync(dir).isDirectory()) return files;
  } catch {
    return files;
  }
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, files);
    else if (/\.(md|mdx|ts|mts)$/.test(entry.name)) files.push(full);
  }
  return files;
}

const docFiles = [
  resolve(repoRoot, "README.md"),
  resolve(repoRoot, "CONTRIBUTING.md"),
  ...walkFiles(resolve(repoRoot, "docs")),
  ...walkFiles(resolve(repoRoot, "examples")),
].filter((file) => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
});

const IMPORT_STATEMENT =
  /import\s+(?:type\s+)?(?:\*\s+as\s+\w+|\{([^}]*)\}|\w+)\s+from\s*["']([^"']+)["']/g;

const problems = [];
let checkedImports = 0;

for (const file of docFiles) {
  const relative = file.slice(repoRoot.length + 1);
  const text = readFileSync(file, "utf8");
  for (const [, bindings, specifier] of text.matchAll(IMPORT_STATEMENT)) {
    if (specifier !== pkgName && !specifier.startsWith(`${pkgName}/`)) continue;
    checkedImports++;
    if (!exportEntries.has(specifier)) {
      problems.push(`${relative}: unknown package entry "${specifier}"`);
      continue;
    }
    if (!bindings) continue;
    const names = exportEntries.get(specifier);
    for (const part of bindings.split(",")) {
      const name = part
        .trim()
        .replace(/^type\s+/, "")
        .split(/\s+as\s+/)[0];
      if (name && !names.has(name)) {
        problems.push(`${relative}: "${specifier}" does not export "${name}"`);
      }
    }
  }
}

if (checkedImports === 0) {
  console.error("check-docs-imports: found zero documented imports to check.");
  process.exit(1);
}

if (problems.length > 0) {
  console.error(
    `check-docs-imports: ${problems.length} invalid documented import(s):\n  ${problems.join("\n  ")}`,
  );
  process.exit(1);
}

// Inside the repository, so that `alchemy-aliyun` resolves to this package.
const scratch = mkdtempSync(join(repoRoot, ".docs-check-"));
let checkedBlocks = 0;
try {
  for (const file of docFiles.filter((path) => path.endsWith(".md")))
    for (const [, block] of readFileSync(file, "utf8").matchAll(/^```ts\n([\s\S]*?)^```/gm))
      writeFileSync(join(scratch, `block-${++checkedBlocks}.ts`), block);
  writeFileSync(
    join(scratch, "tsconfig.json"),
    JSON.stringify({ extends: "../tsconfig.json", include: ["*.ts"] }),
  );
  const tsc = resolve(repoRoot, "node_modules", ".bin", "tsc");
  const { status, stdout, stderr } = spawnSync(tsc, ["-p", scratch], { encoding: "utf8" });
  if (status !== 0) {
    console.error(`check-docs-imports: a documented example does not compile:\n${stdout}${stderr}`);
    process.exitCode = 1;
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
if (process.exitCode) process.exit();

console.log(
  `check-docs-imports: compiled ${checkedBlocks} example(s) and verified ${checkedImports} import(s) across ${docFiles.length} file(s) against ${exportEntries.size} built entries.`,
);
