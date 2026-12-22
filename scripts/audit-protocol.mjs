// Checks the parts of the package that a type check does not see:
//
// - src/ has explicit `.js` in every relative import, and the file exists;
// - every signed RPC and ROA service in src/Region.ts has a doc comment, and its
//   host and API version are the ones Alibaba Cloud documents;
// - no exported signature contains `any`;
// - every package subpath has code and types in dist/, and the only runtime
//   dependencies are the two the package allows. It talks to Alibaba Cloud
//   without an Alibaba Cloud SDK.
//
// It reads dist/, so run the build first.
import { existsSync } from "node:fs";
import { posix, resolve } from "node:path";
import {
  importBuilt,
  lineOf,
  main,
  readManifest,
  readTree,
  repoRoot,
  withoutComments,
} from "./lib/repository.mjs";

/**
 * Hosts and API versions as documented on 2026-12-22. `hosts` are templates;
 * `{region}` and `{account}` stand for one label. RPC hosts come from
 * `https://api.aliyun.com/meta/v1/products/<product>/endpoints.json`, and the
 * account host of FC from `https://help.aliyun.com/en/functioncompute/fc-endpoints`.
 */
const DOCUMENTED = {
  alidns: { product: "Alidns", version: "2015-01-09", hosts: ["alidns.aliyuncs.com"] },
  ecs: { product: "Ecs", version: "2014-05-26", hosts: ["ecs.{region}.aliyuncs.com"] },
  fc: { product: "FC", version: "2023-03-30", hosts: ["{account}.{region}.fc.aliyuncs.com"] },
  ram: { product: "Ram", version: "2015-05-01", hosts: ["ram.aliyuncs.com"] },
  rds: {
    product: "Rds",
    version: "2014-08-15",
    hosts: ["rds.aliyuncs.com", "rds.{region}.aliyuncs.com"],
  },
  sts: { product: "Sts", version: "2015-04-01", hosts: ["sts.{region}.aliyuncs.com"] },
  vpc: { product: "Vpc", version: "2016-04-28", hosts: ["vpc.{region}.aliyuncs.com"] },
};
/** OSS signs with OSS4-HMAC-SHA256 and has no API version. */
const OSS_HOST = "oss-{region}.aliyuncs.com";
const DEPENDENCIES = ["fast-xml-parser", "zod"];
const REGION = "cn-hongkong";
const ACCOUNT = "123456";
const SPECIFIER = /\b(?:from|import)\s*\(?\s*["'](\.[^"']*)["']/g;

function importProblems(files) {
  const problems = [];
  for (const [path, original] of Object.entries(files)) {
    const text = withoutComments(original);
    for (const { 1: specifier, index } of text.matchAll(SPECIFIER)) {
      const at = `${path}:${lineOf(text, index)}`;
      if (!specifier.endsWith(".js"))
        problems.push(`${at} imports "${specifier}" without the .js extension`);
      else if (!files[posix.join(posix.dirname(path), specifier).replace(/\.js$/, ".ts")])
        problems.push(`${at} imports "${specifier}", which does not exist`);
    }
  }
  return problems;
}
function hostProblems(files, endpointHost) {
  const problems = [];
  const region = files["src/Region.ts"] ?? "";
  const versions = Object.fromEntries(
    [
      ...(/\bconst version = \{([^}]*)\}/
        .exec(withoutComments(files["src/Protocol/client.ts"] ?? ""))?.[1]
        .matchAll(/(\w+):\s*"([^"]+)"/g) ?? []),
    ].map(([, service, version]) => [service, version]),
  );
  for (const service of new Set([...Object.keys(endpointHost), ...Object.keys(versions)])) {
    const build = endpointHost[service];
    if (!build) {
      problems.push(`src/Region.ts has no host for ${service}`);
      continue;
    }
    if (!new RegExp(`\\*/\\s*\\n\\s*${service}: \\(`).test(region))
      problems.push(`src/Region.ts: the ${service} host has no doc comment`);
    const host = service === "fc" ? build(ACCOUNT, REGION) : build(REGION);
    const documented = service === "oss" ? { hosts: [OSS_HOST] } : DOCUMENTED[service];
    if (!documented) {
      problems.push(`${service} (${host}) is not in the documented hosts of this audit`);
      continue;
    }
    const hosts = documented.hosts.map((h) =>
      h.replace("{region}", REGION).replace("{account}", ACCOUNT),
    );
    if (!hosts.includes(host))
      problems.push(`src/Region.ts: ${service} is ${host}, documented as ${hosts.join(" or ")}`);
    if (versions[service] !== documented.version)
      problems.push(
        `src/Protocol/client.ts: ${service} uses API version ${versions[service]}, documented as ${documented.version}`,
      );
  }
  return problems;
}

/**
 * @param {{
 *   files: Record<string, string>,
 *   declarations: Record<string, string>,
 *   manifest: { exports: Record<string, unknown>, dependencies?: Record<string, string> },
 *   endpointHost: Record<string, (...args: string[]) => string>,
 *   exists: (path: string) => boolean,
 * }} repository
 */
export function auditProtocol({ files, declarations, manifest, endpointHost, exists }) {
  const problems = [...importProblems(files), ...hostProblems(files, endpointHost)];
  for (const [path, original] of Object.entries(declarations)) {
    const text = withoutComments(original);
    for (const { index } of text.matchAll(/\bany\b/g))
      problems.push(`${path}:${lineOf(text, index)} has \`any\` in an exported signature`);
  }
  const subpaths = Object.entries(manifest.exports).filter(([path]) => path !== "./package.json");
  for (const [subpath, target] of subpaths) {
    const { types, import: code } = typeof target === "object" && target ? target : {};
    if (!/^\.\/dist\/.+\.d\.ts$/.test(types ?? "") || !exists(types))
      problems.push(`package.json#exports["${subpath}"] has no built types: ${types}`);
    if (!/^\.\/dist\/.+(?<!\.d)\.js$/.test(code ?? "") || !exists(code))
      problems.push(`package.json#exports["${subpath}"] has no built code: ${code}`);
  }
  const dependencies = Object.keys(manifest.dependencies ?? {}).toSorted();
  for (const name of dependencies)
    if (!DEPENDENCIES.includes(name)) problems.push(`package.json depends on ${name} at runtime`);
  return { problems, subpaths: subpaths.length };
}

/** The repository as {@link auditProtocol} wants it. */
export async function collect() {
  const { endpointHost } = await importBuilt("dist/Region.js");
  return {
    files: readTree("src", ".ts"),
    declarations: readTree("dist", ".d.ts"),
    manifest: readManifest(),
    endpointHost,
    exists: (path) => existsSync(resolve(repoRoot, path)),
  };
}

await main(import.meta, "audit-protocol", async () => {
  const repository = await collect();
  const { problems, subpaths } = auditProtocol(repository);
  const [sources, services] = [repository.files, repository.endpointHost].map(
    (r) => Object.keys(r).length,
  );
  return {
    problems,
    summary: `${sources} source files, ${services} service hosts and ${subpaths} package subpaths are sound.`,
  };
});
