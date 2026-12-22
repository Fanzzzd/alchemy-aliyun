// Checks what the package puts on the wire, and the parts that a type check
// does not see:
//
// - the built package sends every operation it has to a fake `fetch`, and each
//   request must have the host, API version, method, path and signature that
//   Alibaba Cloud documents. scripts/lib/official.mjs has the documentation and
//   scripts/lib/wire.mjs a signature check of its own, both independent of src/;
// - the call of a binding sends exactly the one request that
//   scripts/lib/scenarios.mjs writes down for it: operation, method, bucket, path,
//   query, headers and body. A resource sends all of its operations, and no other;
// - every operation that src/ names is among those requests. A call whose
//   operation is not a plain literal is a problem, because nobody could tell;
// - only the client signs requests;
// - src/ has explicit `.js` in every relative import, and the file exists;
// - every host in src/Region.ts has a doc comment and is a documented one;
// - no exported signature contains `any`;
// - every package subpath has code and types in dist/, and the only runtime
//   dependencies are the two the package allows. It talks to Alibaba Cloud
//   without an Alibaba Cloud SDK.
//
// It runs dist/, so run the build first.
import { existsSync } from "node:fs";
import { posix, resolve } from "node:path";
import { captureRequests, identify, REGIONS } from "./lib/capture.mjs";
import { hostsOf, OPERATIONS, ossOperation, protocolProblems } from "./lib/official.mjs";
import {
  importBuilt,
  lineOf,
  main,
  readManifest,
  readTree,
  repoRoot,
  withoutComments,
} from "./lib/repository.mjs";
import { bare, keyOf, lineAt, parse, pathOf, stringOf, walk } from "./lib/syntax.mjs";
import { BUCKET, CALLS, RESOURCES, RPC } from "./lib/scenarios.mjs";
import { verifyAcs3, verifyOss4 } from "./lib/wire.mjs";

const DEPENDENCIES = ["fast-xml-parser", "zod"];
const REGION = "cn-hongkong";
const ACCOUNT = "123456";
const SPECIFIER = /\b(?:from|import)\s*\(?\s*["'](\.[^"']*)["']/g;
const CLIENT = "src/Protocol/client.ts";
/** Methods of the client that send an operation, and where its name is among the arguments. */
const SENDERS = { rpc: 1, fc: 0, fcRaw: 0 };
/** Objects with a field of the same name that is not a method of the client. */
const NOT_CLIENTS = new Set(["endpointHost", "version"]);
const SIGNERS = new Set(["signAcs3Request", "signOss4Request", "presignOss4Url"]);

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
  for (const [service, build] of Object.entries(endpointHost)) {
    if (!new RegExp(`\\*/\\s*\\n\\s*${service}: \\(`).test(region))
      problems.push(`src/Region.ts: the ${service} host has no doc comment`);
    const host = service === "fc" ? build(ACCOUNT, REGION) : build(REGION);
    const hosts = hostsOf(service, REGION, ACCOUNT);
    if (!hosts) problems.push(`${service} (${host}) is not in scripts/lib/official.mjs`);
    else if (!hosts.includes(host))
      problems.push(`src/Region.ts: ${service} is ${host}, documented as ${hosts.join(" or ")}`);
  }
  return problems;
}

/** Every value an expression can have, when all of them are plain strings. */
function choices(node) {
  const value = bare(node);
  if (value?.type !== "ConditionalExpression") {
    const text = stringOf(value);
    return text === undefined ? undefined : [text];
  }
  const [yes, no] = [choices(value.consequent), choices(value.alternate)];
  return yes && no && [...yes, ...no];
}
/**
 * The operations that src/ names.
 * @param {Record<string, string>} files
 * @returns {{ operations: { service: string, action: string, at: string }[], problems: string[] }}
 */
export function operationsIn(files) {
  const operations = [],
    problems = [];
  for (const [path, text] of Object.entries(files))
    walk(parse(text), (node, ancestors) => {
      const at = `${path}:${lineAt(text, node)}`;
      const parent = ancestors.at(-1);
      if (node.type === "CallExpression") {
        const callee = pathOf(node.callee) ?? "";
        const [sender, ...owner] = callee.split(".").toReversed();
        if (SIGNERS.has(sender) && path !== CLIENT)
          problems.push(`${at} signs a request outside ${CLIENT}`);
        // The object in front may be any expression, such as `(yield* client()).rpc`.
        const member = bare(node.callee);
        const name = sender || (member?.type === "MemberExpression" && member.property.name);
        if (!Object.hasOwn(SENDERS, name) || NOT_CLIENTS.has(owner[0])) return;
        const position = SENDERS[name];
        const services = position ? choices(node.arguments[0]) : ["fc"];
        const actions = choices(node.arguments[position]);
        if (!services || !actions)
          return void problems.push(`${at} sends an operation this audit cannot read`);
        for (const service of services)
          for (const action of actions) operations.push({ service, action, at });
        return;
      }
      // A client method that is passed around could be called with anything.
      const taken =
        node.type === "MemberExpression"
          ? node.computed
            ? stringOf(node.property)
            : bare(parent)?.callee === node || NOT_CLIENTS.has(pathOf(node.object))
              ? undefined
              : node.property.name
          : node.type === "Property" && parent.type === "ObjectPattern"
            ? keyOf(node)
            : undefined;
      if (taken !== undefined && Object.hasOwn(SENDERS, taken))
        problems.push(`${at} takes \`${taken}\` off the client, which hides what it sends`);
    });
  return { operations, problems };
}

/** The bucket in the host of an OSS request. */
const bucketOf = ({ host, region, account }) => {
  const [endpoint] = hostsOf("oss", region, account);
  const bucket = host.slice(0, -endpoint.length - 1);
  if (host === `${bucket}.${endpoint}` && /^[a-z0-9-]+$/.test(bucket)) return bucket;
};
const readOss = (request) =>
  ossOperation({
    method: request.method,
    bucket: bucketOf(request) ?? "",
    key: decodeURIComponent(request.path.slice(1)),
    query: new URLSearchParams(request.search),
    headers: request.headers,
  });
/** What is wrong with a captured request, whatever it is for. */
function requestProblems(request) {
  const { from, protocol, host, path, headers, region, account } = request;
  const where = `${from} in ${region}`;
  const problems = [];
  if (protocol !== "https:") problems.push(`${where} is sent over ${protocol}`);
  if (headers["x-acs-action"]) {
    problems.push(...protocolProblems(request, { region, account }));
    const { error } = verifyAcs3(request, identify);
    if (error) problems.push(`${where} is not signed as documented: ${error}`);
    return problems;
  }
  const bucket = bucketOf(request);
  if (!bucket) {
    const [endpoint] = hostsOf("oss", region, account);
    return [...problems, `${where} goes to ${host}, documented as <bucket>.${endpoint}`];
  }
  const { error } = verifyOss4({ ...request, path: `/${bucket}${path}` }, region, identify);
  if (error) problems.push(`${where} is not signed as documented: ${error}`);
  try {
    readOss(request);
  } catch (cause) {
    problems.push(`${where}: ${cause.message}`);
  }
  return problems;
}

/** Parameters that sign a URL, and headers that sign or trace a request. wire.mjs checks the signatures. */
const SIGNATURE =
  /^x-oss-(?:additional-headers|credential|date|security-token|signature|signature-version)=/;
const TRANSPORT =
  /^(?:authorization|b3|host|traceparent|x-acs-.+|x-oss-(?:content-sha256|date|security-token))$/;
/** A request the way scenarios.mjs writes it down. */
function written(request) {
  const { method, path, search, headers } = request;
  let operation = headers["x-acs-action"];
  try {
    operation ??= readOss(request).operation;
  } catch {
    operation = "Unknown";
  }
  const query = (search ? search.split("&") : [])
    .filter((parameter) => !SIGNATURE.test(parameter))
    .toSorted()
    .join("&");
  return `${operation} ${method} ${path}${query && "?" + query}`;
}
/** Every header that says what to do, in a fixed order. */
const meaningOf = (headers) =>
  JSON.stringify(
    Object.entries(headers)
      .filter(([name, value]) => value !== undefined && !TRANSPORT.test(name))
      .toSorted(([a], [b]) => (a < b ? -1 : 1)),
  );
/** Bytes in a form that shows every one of them. */
const shown = (bytes) =>
  `${bytes.length} bytes "${Buffer.from(bytes)
    .toString("latin1")
    .replaceAll(/[^ !#-[\]-~]/g, (c) => "\\x" + c.charCodeAt(0).toString(16).padStart(2, "0"))}"`;
/** How the requests of one scenario differ from the one that is expected. */
function callProblems(where, requests, { sends, bucket = BUCKET, headers = {}, body = "" }) {
  const problems = [];
  const expect = (what, sent, expected) => {
    if (sent !== expected)
      problems.push(`${where} sends ${what}${sent}, documented as ${expected}`);
  };
  expect("this many requests: ", requests.length, 1);
  for (const request of requests) {
    expect("", written(request), sends);
    if (!request.headers["x-acs-action"]) expect("to the bucket ", bucketOf(request), bucket);
    expect("the headers ", meaningOf(request.headers), meaningOf(headers));
    // As bytes, since decoding would drop a byte order mark and repair invalid text.
    const expected = Buffer.from(body, "utf8");
    if (!expected.equals(request.body)) expect("the body ", shown(request.body), shown(expected));
  }
  return problems;
}
/** Where what the package sent differs from scenarios.mjs. */
function scenarioProblems(captured) {
  const problems = [];
  // Of RPC operations only the name differs. auditProtocol looks for those that are missing.
  const calls = new Set(captured.map((r) => r.from).filter((from) => /^[a-z]+ [A-Z]/.test(from)));
  for (const region of REGIONS) {
    const sentBy = (from) => captured.filter((r) => r.from === from && r.region === region);
    for (const from of calls) {
      const sends = `${from.split(" ")[1]} POST /?Format=JSON`;
      problems.push(...callProblems(`${from} in ${region}`, sentBy(from), { ...RPC, sends }));
    }
    for (const [from, expected] of Object.entries(CALLS))
      problems.push(...callProblems(`${from} in ${region}`, sentBy(from), expected));
    for (const [from, { sends }] of Object.entries(RESOURCES)) {
      const where = `${from} in ${region}`;
      const own = sentBy(from);
      const sent = new Set(own.map(written));
      const expected = new Set(sends.map((s) => s.replace("{region}", region)));
      for (const request of sent)
        if (!expected.has(request))
          problems.push(`${where} sends ${request}, which is none of its operations`);
      for (const request of expected)
        if (!sent.has(request)) problems.push(`${where} does not send ${request}`);
      for (const bucket of new Set(
        own.flatMap((r) => (r.headers["x-acs-action"] ? [] : bucketOf(r))),
      ))
        if (bucket !== BUCKET) problems.push(`${where} sends to the bucket ${bucket}`);
    }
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
 *   captured: { requests: import("./lib/capture.mjs").Captured[], problems: string[] },
 * }} repository
 */
export function auditProtocol({ files, declarations, manifest, endpointHost, exists, captured }) {
  const { operations, problems: unreadable } = operationsIn(files);
  const problems = [
    ...importProblems(files),
    ...hostProblems(files, endpointHost),
    ...unreadable,
    ...captured.problems,
    ...captured.requests.flatMap(requestProblems),
    ...scenarioProblems(captured.requests),
  ];
  const sent = new Set(captured.requests.flatMap(({ headers }) => headers["x-acs-action"] ?? []));
  for (const { service, action, at } of operations) {
    const documented = OPERATIONS.get(action);
    if (documented?.service !== service)
      problems.push(`${at} sends ${action}, which scripts/lib/official.mjs has not for ${service}`);
    else if (!sent.has(action)) problems.push(`${at} sends ${action}, which was not captured`);
  }
  // One mistake in the client shows in every request.
  const unique = [...new Set(problems)];

  for (const [path, original] of Object.entries(declarations)) {
    const text = withoutComments(original);
    for (const { index } of text.matchAll(/\bany\b/g))
      unique.push(`${path}:${lineOf(text, index)} has \`any\` in an exported signature`);
  }
  const subpaths = Object.entries(manifest.exports).filter(([path]) => path !== "./package.json");
  for (const [subpath, target] of subpaths) {
    const { types, import: code } = typeof target === "object" && target ? target : {};
    if (!/^\.\/dist\/.+\.d\.ts$/.test(types ?? "") || !exists(types))
      unique.push(`package.json#exports["${subpath}"] has no built types: ${types}`);
    if (!/^\.\/dist\/.+(?<!\.d)\.js$/.test(code ?? "") || !exists(code))
      unique.push(`package.json#exports["${subpath}"] has no built code: ${code}`);
  }
  const dependencies = Object.keys(manifest.dependencies ?? {}).toSorted();
  for (const name of dependencies)
    if (!DEPENDENCIES.includes(name)) unique.push(`package.json depends on ${name} at runtime`);
  return { problems: unique, subpaths: subpaths.length, operations: sent.size };
}

/** The repository as {@link auditProtocol} wants it. */
export async function collect() {
  const { endpointHost } = await importBuilt("dist/Region.js");
  const files = readTree("src", ".ts");
  const calls = new Map(
    operationsIn(files)
      .operations.filter(({ service }) => service !== "fc")
      .map((operation) => [`${operation.service} ${operation.action}`, operation]),
  );
  return {
    files,
    declarations: readTree("dist", ".d.ts"),
    manifest: readManifest(),
    endpointHost,
    exists: (path) => existsSync(resolve(repoRoot, path)),
    captured: await captureRequests(await importBuilt("dist/index.js"), [...calls.values()]),
  };
}

await main(import.meta, "audit-protocol", async () => {
  const repository = await collect();
  const { problems, subpaths, operations } = auditProtocol(repository);
  const { length } = repository.captured.requests;
  return {
    problems,
    summary: `${length} captured requests match the documentation of ${operations} operations and OSS. ${Object.keys(repository.files).length} source files and ${subpaths} package subpaths are sound.`,
  };
});
