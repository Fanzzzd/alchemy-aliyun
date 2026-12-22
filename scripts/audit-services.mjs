// Checks that every service directory in src/ is wired up completely:
//
// - every Resource has a provider that can read, write and delete it, is
//   registered in src/Providers.ts, and is exported from its service, the root
//   and the package subpath;
// - every Binding.Service has an `<Name>Http` layer that is exported and
//   registered, and a `describe("<Name>")` block with tests;
// - no binding asks for every resource or a wildcard action. An API that has no
//   resource says so in a comment above the grant:
//   `// audit:service-scoped <why the API has no resource>`.
//
// What is registered and exported comes from the built package, so run the
// build first. The rest comes from the source text.
import { Effect, Layer } from "effect";
import {
  exportProblem,
  importBuilt,
  lineOf,
  main,
  readManifest,
  readTree,
  withoutComments,
} from "./lib/repository.mjs";

/** Directories in src/ that declare no cloud resource or binding. */
const SUPPORT = new Set(["Alchemist", "Protocol", "StateStore"]);
const RESOURCE = /\bconst (\w+) = Resource<(\w+)>\(\s*"([^"]+)"/g;
const BINDING = /\bconst (\w+) = Binding\.Service<(\w+)>\(\s*"([^"]+)"/g;
const PLACEHOLDER = /not (?:yet )?implemented|\bTODO\b|\bFIXME\b/i;
/** Any call that creates one, however it is written. */
const DECLARES = {
  Resource: /=\s*Resource(?:<[^();]*>)?\(/g,
  Binding: /=\s*Binding\.Service(?:<[^();]*>)?\(/g,
};
const GRANT = /\b(Action|action|Resource)\s*:/g;
/** `*`, or a resource name whose resource is `*`. */
const EVERY_RESOURCE = /^(?:acs:[^:]*:[^:]*:[^:]*:)?\*$/;
const SERVICE_SCOPED = /\/\/ audit:service-scoped \S+/;

const count = (text, pattern) => [...text.matchAll(pattern)].length;
/** The source from `start` to the next top-level statement that begins with `boundary`. */
const block = (text, start, boundary) => {
  const rest = text.slice(start + 1);
  const end = rest.search(boundary);
  return end < 0 ? rest : rest.slice(0, end);
};

/** Find `<const> = provider(<resource>, …)` among the files of a service. */
function providerOf(files, name) {
  for (const [path, text] of files) {
    const start = text.search(new RegExp(`\\bconst \\w+ = provider\\(\\s*${name},`));
    if (start >= 0) return { path, body: block(text, start, /^(?:export )?(?:const|type) /m) };
  }
}
/**
 * The string literals of the property value at `start`, without the arguments of
 * calls: `[ossArn(name, "*"), "*"]` yields only the second `*`.
 */
function literalsAt(text, start) {
  const literals = [];
  let calls = 0,
    depth = 0;
  for (const { 0: token } of text.slice(start).matchAll(/"[^"\n]*"|[()[\]{},;]/g)) {
    if (token.startsWith('"')) {
      if (!calls) literals.push(token.slice(1, -1));
    } else if (token === "(") calls++;
    else if (token === ")") calls--;
    else if (token === "[" || token === "{") depth++;
    else if (token === "]" || token === "}") depth--;
    if (calls < 0 || depth < 0 || (!calls && !depth && /[,;]/.test(token))) break;
  }
  return literals;
}
function wildcardGrants(path, original) {
  const problems = [];
  const text = withoutComments(original);
  const lines = original.split("\n");
  const refuse = (index, what) => {
    const line = lineOf(text, index);
    if (!SERVICE_SCOPED.test(lines[line - 2] ?? ""))
      problems.push(`${path}:${line} grants too much: ${what}`);
  };
  for (const { 0: match, 1: field, index } of text.matchAll(GRANT)) {
    const wide = field === "Resource" ? EVERY_RESOURCE : /[*?]/;
    const literal = literalsAt(text, index + match.length).find((value) => wide.test(value));
    if (literal !== undefined) refuse(index, `${field} "${literal}"`);
  }
  for (const { index } of text.matchAll(/\bossArn\(\s*"\*"/g)) refuse(index, "every bucket");
  return problems;
}

/**
 * @param {{
 *   files: Record<string, string>,
 *   exports: Record<string, { types?: string, import?: string }>,
 *   registered: string[],
 *   exported: Record<string, { root: string[], subpath: string[] }>,
 * }} repository
 */
export function auditServices({ files, exports, registered, exported }) {
  const problems = [];
  const declared = { resources: [], bindings: [] };
  const directories = [
    ...new Set(Object.keys(files).flatMap((path) => /^src\/(\w+)\//.exec(path)?.[1] ?? [])),
  ].toSorted();
  const tests = Object.entries(files)
    .filter(([path]) => path.startsWith("test/"))
    .map(([, text]) => withoutComments(text));

  for (const service of directories) {
    const sources = Object.entries(files)
      .filter(([path]) => path.startsWith(`src/${service}/`))
      .map(([path, text]) => [path, withoutComments(text)]);
    const resources = [],
      bindings = [];
    for (const [path, text] of sources) {
      const found = {
        Resource: [...text.matchAll(RESOURCE)],
        Binding: [...text.matchAll(BINDING)],
      };
      if (
        found.Resource.length !== count(text, DECLARES.Resource) ||
        found.Binding.length !== count(text, DECLARES.Binding)
      )
        problems.push(`${path} declares a resource or binding in a form this audit cannot read`);
      for (const [kind, matches] of Object.entries(found))
        for (const [, name, type, id] of matches) {
          if (name !== type || id !== `Aliyun.${service}.${name}`)
            problems.push(`${path}: ${name} should be "Aliyun.${service}.${name}", not "${id}"`);
          (kind === "Resource" ? resources : bindings).push({ name, id, path });
        }
    }
    const empty = !resources.length && !bindings.length;
    if (SUPPORT.has(service)) {
      if (!empty) problems.push(`src/${service} declares resources but is listed as support code`);
      continue;
    }
    if (empty) {
      problems.push(`src/${service} declares no resource or binding`);
      continue;
    }

    const missing = exportProblem(exports, "./" + service, service + "/index");
    if (missing) problems.push(missing);
    if (!files[`src/${service}/index.ts`]) problems.push(`src/${service}/index.ts is missing`);
    const offered = exported[service] ?? { root: [], subpath: [] };
    const requireExport = (name) => {
      if (!offered.subpath.includes(name))
        problems.push(`src/${service}/index.ts does not export ${name}`);
      if (!offered.root.includes(name))
        problems.push(`src/index.ts does not export ${service}.${name}`);
    };
    const requireRegistered = ({ id }) => {
      if (!registered.includes(id)) problems.push(`src/Providers.ts does not register ${id}`);
    };

    for (const resource of resources) {
      requireExport(resource.name);
      requireRegistered(resource);
      const provider = providerOf(sources, resource.name);
      if (!provider) {
        problems.push(`${resource.path}: ${resource.name} has no provider`);
        continue;
      }
      for (const step of ["read", "reconcile", "delete"])
        if (!new RegExp(`\\b${step}:`).test(provider.body))
          problems.push(`${provider.path}: the provider of ${resource.name} has no ${step}`);
      if (PLACEHOLDER.test(provider.body))
        problems.push(`${provider.path}: the provider of ${resource.name} is a placeholder`);
    }
    for (const binding of bindings) {
      const { name } = binding;
      requireExport(name);
      requireExport(name + "Http");
      requireRegistered(binding);
      const path = `src/${service}/${name}Http.ts`;
      if (
        !new RegExp(`\\bconst ${name}Http = Layer\\.effect\\(\\s*${name},`).test(files[path] ?? "")
      )
        problems.push(`${path} does not define ${name}Http as a layer of ${name}`);
      const title = new RegExp(`^describe\\("(?:${service}\\.)?${name}"`, "m");
      if (
        !tests.some((text) => {
          const start = text.search(title);
          return start >= 0 && /\bit(?:\.each)?\(/.test(block(text, start, /^describe\(/m));
        })
      )
        problems.push(`test/ has no describe("${name}") block with tests`);
    }
    for (const [path] of sources)
      if (path.endsWith("Http.ts")) problems.push(...wildcardGrants(path, files[path]));
    declared.resources.push(...resources);
    declared.bindings.push(...bindings);
  }
  const known = new Set([...declared.resources, ...declared.bindings].map((d) => d.id));
  for (const id of registered)
    if (id.startsWith("Aliyun.") && !known.has(id))
      problems.push(`src/Providers.ts registers ${id}, which no service declares`);
  return { problems, ...declared };
}

/** The repository as {@link auditServices} wants it. */
export async function collect() {
  const root = await importBuilt("dist/index.js");
  const { exports } = readManifest();
  const environment = Layer.succeed(root.AliyunEnvironment, () => Effect.die("no cloud here"));
  const context = await Effect.runPromise(
    Effect.scoped(Layer.build(root.resources.pipe(Layer.provide(environment)))),
  );
  const files = { ...readTree("src", ".ts"), ...readTree("test", ".ts") };
  const exported = {};
  for (const [subpath, target] of Object.entries(exports)) {
    const service = subpath.slice(2);
    if (!target.import || !files[`src/${service}/index.ts`]) continue;
    const module = await importBuilt(target.import);
    // A copy is not the same resource, so only the same value counts.
    exported[service] = {
      subpath: Object.keys(module),
      root: Object.keys(module).filter((name) => root[service]?.[name] === module[name]),
    };
  }
  return { files, exports, registered: [...context.mapUnsafe.keys()], exported };
}

await main(import.meta, "audit-services", async () => {
  const { problems, resources, bindings } = auditServices(await collect());
  return {
    problems,
    summary: `${resources.length} resources and ${bindings.length} bindings are complete.`,
  };
});
