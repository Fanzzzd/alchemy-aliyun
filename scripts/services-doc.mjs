// Writes docs/services.md, the inventory of every resource, binding, API and permission:
//
//   node scripts/services-doc.mjs           writes the file
//   node scripts/services-doc.mjs --check   fails if the file is not what it would write
//
// Nothing in the inventory is typed by hand. The resources and bindings are those the built
// package registers, and their descriptions are the first sentence of their doc comments. The
// operations are those that src/ sends or that the scenarios of the protocol audit captured,
// the versions, hosts and permissions are from scripts/lib/official.mjs, and the grants of a
// binding are what it asks for when it runs. So run the build first.
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { collect as collectProtocol, operationsIn } from "./audit-protocol.mjs";
import { collect as collectServices } from "./audit-services.mjs";
import { DOMAIN, PLACE, PROJECT, SECRET_KEY, TARGET } from "./lib/bindings.mjs";
import {
  documentedPermission,
  hostsOf,
  operationOf,
  OSS_HOST,
  ossOperation,
  SERVICES,
} from "./lib/official.mjs";
import { repoRoot } from "./lib/repository.mjs";

const PATH = "docs/services.md";
/** The services in reading order, with their name and the APIs that belong to them. */
const PILLARS = {
  RAM: ["Resource Access Management", "ram", "sts"],
  OSS: ["Object Storage Service", "oss"],
  VPC: ["Virtual Private Cloud", "vpc", "ecs"],
  RDS: ["ApsaraDB RDS", "rds"],
  KVStore: ["Tair and Redis (ApsaraDB)", "kvstore"],
  FC: ["Function Compute 3.0", "fc"],
  DNS: ["Alibaba Cloud DNS", "alidns"],
  KMS: ["Key Management Service and Secrets Manager", "kms"],
  MNS: ["Message Service", "mns"],
  SLS: ["Log Service", "sls"],
  CR: ["Container Registry Enterprise Edition", "cr"],
  CAS: ["Certificate Management Service", "cas"],
};
/** The version of the metadata of Object Storage Service. Its requests do not name one. */
const OSS_VERSION = "2019-05-17";
const SIGNATURES = {
  mns: "`MNS` (HMAC-SHA1)",
  oss: "`OSS4-HMAC-SHA256`",
  sls: "`LOG` (HMAC-SHA1)",
};
const code = (text) => "`" + text + "`";
const table = (head, rows) =>
  [head, head.map(() => "---"), ...rows].map((cells) => `| ${cells.join(" | ")} |`).join("\n");

/** Policies that Alibaba Cloud maintains. A policy is one of them or one of yours. */
const SYSTEM = "acs:ram:*:system:";

/** The first sentence of the doc comment above a declaration. */
function describe(files, { name }, service) {
  for (const [path, text] of Object.entries(files)) {
    if (!path.startsWith(`src/${service}/`)) continue;
    const found = new RegExp(
      `/\\*\\*((?:(?!\\*/)[\\s\\S])*)\\*/\\s*export (?:type ${name} = Resource<|interface ${name} extends Binding\\.Service<)`,
    ).exec(text);
    if (!found) continue;
    const comment = found[1]
      .replaceAll(/^\s*\* ?/gm, "")
      .replaceAll(/\{@link (\w+)\}/g, "`$1`")
      .replaceAll(/\s+/g, " ")
      .trim();
    return /^.*?[.:](?= |$)/.exec(comment)?.[0].replace(/:$/, ".");
  }
}
/** A grant of a binding with names in place of what the audit bound it to. */
const readable = (resource) =>
  resource
    .replaceAll(PLACE.region, "{region}")
    .replaceAll(PLACE.account, "{account}")
    .replaceAll(PROJECT, "{project}")
    .replaceAll(SECRET_KEY, "{encryptionKeyId}")
    .replaceAll(DOMAIN, "{target}")
    .replaceAll(TARGET, "{target}");
/** Each action of some statements, with the resource it is on. */
const grantsIn = (statements) =>
  new Set(
    statements.flatMap(({ Action, Resource }) =>
      [Action].flat().map((a) => `${code(a)} on ${code(readable([Resource].flat().join(" ")))}`),
    ),
  );
/** What a binding asks for with nothing but its target, and what each of its options adds. */
function grantsOf(cases) {
  // The name of a bucket is all there is to say about it.
  const isPlaced = cases.some(({ form }) => form?.placed);
  const placed = cases.filter(({ form }) => !!form?.placed === isPlaced && !form?.encrypted);
  const bare = grantsIn(placed.find(({ omitted }) => omitted).statements);
  const added = new Set();
  for (const { options, statements } of placed) {
    const set = Object.entries(options ?? {}).filter(([, value]) => value !== undefined);
    if (set.length !== 1 || set[0][1] !== true) continue;
    const more = [...grantsIn(statements)].filter((grant) => !bare.has(grant));
    if (more.length) added.add(`with ${code(set[0][0] + ": true")} also ${more.join(", ")}`);
  }
  const encrypted = cases.find(({ form, omitted }) => form?.encrypted && form.placed && omitted);
  const onKey = encrypted && [...grantsIn(encrypted.statements)].filter((g) => !bare.has(g));
  if (onKey?.length) added.add(`with a key of its own also ${onKey.join(", ")}`);
  return [[...bare].join(", "), ...added].join("; ");
}

/** The permissions of the requests to OSS that resources send. */
function ossRows(requests) {
  const rows = new Map();
  for (const { from, method, host, path, search, headers } of requests) {
    if (!from.startsWith("Aliyun.") || headers["x-acs-action"]) continue;
    if (headers["x-mns-version"] || headers["x-log-apiversion"]) continue;
    const key = decodeURIComponent(path.slice(1));
    const query = new URLSearchParams(search);
    const bucket = host.split(".")[0];
    const { operation, needs } = ossOperation({ method, bucket, key, query, headers });
    for (const { action, key: on } of needs) {
      const resource = `acs:oss:*:{account}:{BucketName}${on ? "/{ObjectName}" : ""}`;
      rows.set(`${operation} ${action}`, [operation, action, [resource]]);
    }
  }
  return [...rows.values()];
}

export async function render() {
  const { exported, evaluated } = await collectServices();
  const { files, captured } = await collectProtocol();
  const ofResources = captured.requests.filter(
    ({ from }) => from.startsWith("Aliyun.") && !evaluated[from.split(" ")[0]],
  );
  /** What a deployment sends, as `<service> <operation>`. Bindings send theirs at run time. */
  const sent = new Set(
    operationsIn(files)
      .operations.filter(({ at }) => !/(?:Http|AliyunBindings)\.ts:\d+$/.test(at))
      .map(({ service, action }) => `${service} ${action}`),
  );
  for (const request of ofResources) {
    if (!/x-(?:acs-action|mns-version|log-apiversion)/.test(Object.keys(request.headers).join()))
      continue;
    const { service, operation } = operationOf(request, request.region);
    sent.add(`${service} ${operation}`);
  }
  const operationsOf = (api) =>
    api === "oss"
      ? ossRows(ofResources)
      : [...sent].flatMap((name) => {
          const [service, operation] = name.split(" ");
          if (service !== api) return [];
          const { action, resources: on } = documentedPermission(service, operation);
          return [[operation, action, on]];
        });

  const overview = [],
    chapters = [];
  const counts = { resources: 0, bindings: 0 };
  for (const [service, [title, ...apis]] of Object.entries(PILLARS)) {
    const own = Object.entries(exported[service].ids).map(([name, id]) => ({ name, id }));
    const described = (declaration) => {
      const text = describe(files, declaration, service);
      if (!text) throw Error(`${declaration.id} has no doc comment`);
      return text;
    };
    const bindings = own.filter(({ id }) => evaluated[id]).toSorted(byName);
    const kinds = own.filter(({ id }) => !evaluated[id]).toSorted(byName);
    counts.resources += kinds.length;
    counts.bindings += bindings.length;
    overview.push([
      `[${code(service)}](#${service.toLowerCase()})`,
      title,
      apis.map((api) => `${code(api)} ${versionOf(api)}`).join(", "),
      kinds.length,
      bindings.length,
    ]);
    chapters.push(
      `## ${service}`,
      `${title}, from ${code("alchemy-aliyun/" + service)}.`,
      table(
        ["API", "Version", "Host", "Signature"],
        apis.map((api) => [
          code(api),
          code(versionOf(api)),
          hostOf(api).map(code).join(", "),
          SIGNATURES[api] ?? "`ACS3-HMAC-SHA256`",
        ]),
      ),
      table(
        ["Resource", "What it is"],
        kinds.map((kind) => [code(`${service}.${kind.name}`), described(kind)]),
      ),
      ...(bindings.length
        ? [
            table(
              ["Runtime binding", "What it does", "What it grants"],
              bindings.map((binding) => [
                code(`${service}.${binding.name}`),
                described(binding),
                grantsOf(evaluated[binding.id]),
              ]),
            ),
          ]
        : []),
      "Operations of a deployment, and the permission each one needs:",
      table(
        ["Operation", "RAM action", "Checked on"],
        apis.flatMap((api) =>
          operationsOf(api)
            .toSorted(([a, x], [b, y]) => (a + " " + x < b + " " + y ? -1 : 1))
            .map(([operation, action, on]) => [
              operation,
              code(action),
              on.map(code).join(" and ").replaceAll(`and \`${SYSTEM}`, `or \`${SYSTEM}`) ||
                code("*"),
            ]),
        ),
      ),
    );
  }
  const unlisted = Object.entries(exported)
    .filter(([service, { ids }]) => !PILLARS[service] && Object.keys(ids).length)
    .map(([service]) => service);
  if (unlisted.length) throw Error(`PILLARS has no ${unlisted.join(", ")}`);

  return `<!-- Written by scripts/services-doc.mjs. Do not edit: \`pnpm run docs:services\` -->

# Services

${counts.resources} resources and ${counts.bindings} runtime bindings of ${Object.keys(PILLARS).length} services. The versions, hosts and permissions are those of the official API metadata, and the quality gates compare every request of the package with them. \`pnpm run check:docs\` fails when this file is out of date.

${table(["Service", "Name", "API", "Resources", "Bindings"], overview)}

How to read the tables:

- \`{region}\`, \`{account}\` and other names in braces stand for your values, and \`{target}\` for the name or ID of what a binding is bound to.
- A binding whose target does not say where it is, such as \`{ bucketName: "uploads" }\`, grants the same on \`*\` in place of the region and the account. Only a DNS binding grants on the domain in the account that deploys, and refuses a target that is not one domain.
- **Checked on** is what the API metadata lists. An action with \`*\` there has to be allowed on \`*\`, because the metadata names no narrower resource.
- A deployment that creates functions also needs \`ram:PassRole\` on the role of each function, and on the role of each \`OSS.BucketEventSource\`.
- The state store in OSS needs \`oss:GetObject\`, \`oss:PutObject\` and \`oss:DeleteObject\` on the objects of its bucket, and \`oss:ListObjects\` on the bucket. \`autoBootstrap\` and \`stateLifecycle\` also need \`oss:GetBucketInfo\` and the operations of \`OSS.Bucket\` that create, protect and delete a bucket.

${chapters.join("\n\n")}
`;
}
const byName = (a, b) => (a.name < b.name ? -1 : 1);
const versionOf = (api) => (api === "oss" ? OSS_VERSION : SERVICES[api].version);
const hostOf = (api) =>
  api === "oss" ? ["{bucket}." + OSS_HOST] : hostsOf(api, "{region}", "{account}");

const written = await render();
if (process.argv.includes("--check")) {
  const current = readFileSync(resolve(repoRoot, PATH), "utf8");
  if (current !== written) {
    console.error(`services-doc: ${PATH} is out of date. Run \`pnpm run docs:services\`.`);
    process.exit(1);
  }
  console.log(`services-doc: ${PATH} is up to date.`);
} else {
  writeFileSync(resolve(repoRoot, PATH), written);
  console.log(`services-doc: wrote ${PATH}.`);
}
