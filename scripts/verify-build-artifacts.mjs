// Verifies that every target promised by `package.json#exports` exists after
// `tsc -p tsconfig.build.json`, every relative specifier in `dist/**/*.js`
// resolves on disk, and every built ESM entry imports cleanly with shared
// module identity.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const packageDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(resolve(packageDir, "package.json"), "utf8"));

function collectTargets(node, targets = new Set()) {
  if (typeof node === "string") {
    if (node.startsWith("./")) targets.add(node);
    return targets;
  }
  if (node !== null && typeof node === "object") {
    for (const value of Object.values(node)) collectTargets(value, targets);
  }
  return targets;
}

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

const missing = [];
for (const target of collectTargets(manifest.exports ?? {})) {
  if (!isFile(resolve(packageDir, target))) missing.push(target);
}
for (const field of ["main", "types"]) {
  const target = manifest[field];
  if (typeof target === "string" && !isFile(resolve(packageDir, target))) {
    missing.push(`${field}: ${target}`);
  }
}

if (missing.length > 0) {
  console.error(
    `verify-build-artifacts: missing ${missing.length} promised build file(s):\n  ${missing.join("\n  ")}`,
  );
  process.exit(1);
}

const distDir = resolve(packageDir, "dist");
function walkBySuffix(directory, suffix, found = []) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) walkBySuffix(path, suffix, found);
    else if (entry.name.endsWith(suffix)) found.push(path);
  }
  return found;
}

const RELATIVE_SPECIFIER = /\bfrom\s*["'](\.[^"']*)["']/g;
const modules = walkBySuffix(distDir, ".js");
const declarations = walkBySuffix(distDir, ".d.ts");
if (modules.length === 0 || declarations.length === 0) {
  console.error("verify-build-artifacts: missing emitted .js or .d.ts files in dist/");
  process.exit(1);
}

const unresolved = [];
for (const modulePath of modules) {
  const source = readFileSync(modulePath, "utf8");
  for (const [, specifier] of source.matchAll(RELATIVE_SPECIFIER)) {
    const target = resolve(dirname(modulePath), specifier);
    if (!specifier.endsWith(".js") || !isFile(target)) {
      unresolved.push(`${modulePath.slice(packageDir.length + 1)} -> ${specifier}`);
    }
  }
}
for (const dtsPath of declarations) {
  const source = readFileSync(dtsPath, "utf8");
  for (const [, specifier] of source.matchAll(RELATIVE_SPECIFIER)) {
    const target = resolve(dirname(dtsPath), specifier).replace(/\.js$/, ".d.ts");
    if (!specifier.endsWith(".js") || !isFile(target)) {
      unresolved.push(`${dtsPath.slice(packageDir.length + 1)} -> ${specifier}`);
    }
  }
}

if (unresolved.length > 0) {
  console.error(
    `verify-build-artifacts: unresolved relative specifier(s) in dist/:\n  ${unresolved.join("\n  ")}`,
  );
  process.exit(1);
}

// Every subpath must hand out the same objects as the root. A second copy of a
// resource or context tag would not match the providers of the first.
const load = (target) => import(pathToFileURL(resolve(packageDir, target)).href);
const root = await load(manifest.exports["."].import);
/** Subpaths whose exports the root offers under another name, or directly. */
const counterparts = { Bindings: root.AliyunBindings, StateStore: root, Protocol: root };
const checks = [];
let entryPoints = 0;
for (const [subpath, target] of Object.entries(manifest.exports)) {
  if (typeof target !== "object") continue;
  entryPoints++;
  if (subpath === ".") continue;
  const name = subpath.slice(2);
  const module = await load(target.import);
  const counterpart = counterparts[name] ?? root[name];
  const shared = Object.keys(module).filter((key) => counterpart && key in counterpart);
  checks.push([`${name} (nothing in common with the root)`, shared.length > 0]);
  // The root offers a namespace whole, and only some of StateStore and Protocol.
  const expected = counterpart === root ? shared : Object.keys(module);
  for (const key of expected) checks.push([`${name}.${key}`, module[key] === counterpart?.[key]]);
}

const mismatched = checks.filter(([, ok]) => !ok).map(([name]) => name);
if (mismatched.length > 0) {
  console.error(`verify-build-artifacts: subpath identity mismatch for: ${mismatched.join(", ")}`);
  process.exit(1);
}

console.log(
  `verify-build-artifacts: verified ${modules.length} built module(s) and ${entryPoints} package entry points.`,
);
