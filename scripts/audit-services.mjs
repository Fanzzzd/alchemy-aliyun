// Checks that every service is wired up completely and that no binding asks for
// more than it names:
//
// - the resources and bindings that src/ declares, that the built package
//   exports and that src/Providers.ts registers are the same;
// - every resource has a provider that can read, write and delete it;
// - every binding has an `<Name>Http` layer;
// - an active test with an `expect` uses every resource and every binding, and
//   the one of a binding is in its `describe("<Name>")` block. The comparison of
//   exports in test/exports.test.ts does not count;
// - every binding is run with its targets as the only arguments, with `undefined` for
//   its options, and with every combination of options that are missing, undefined,
//   false, true or text. It may only ask for named actions on the one target it is
//   bound to, and only `true` turns an option on;
// - all of that is done for a target that only has a name, which allows any region and
//   account, and for one with its resource name, which allows no other. A secret is also
//   tried with a key of its own. A domain with only a name is in the account that deploys,
//   and a DNS binding has to refuse everything that is not one domain, such as `*`;
// - every grant in src/ is written out. An action that is not a plain literal, or
//   a list of grants this audit cannot read, is a problem. So is a grant in the
//   source that no combination of options asks for, or one that only shows up
//   when the binding runs;
// - a binding to KMS, Message Service, Log Service, Container Registry or DNS asks for the
//   actions that the requests in scripts/lib/scenarios.mjs need, and for no other.
//
// An API that has no resource says so in a comment above its grant:
// `// audit:service-scoped <why the API has no resource>`.
//
// The exports, the registry and the grants come from dist/, so run the build first.
import { Effect, Layer } from "effect";
import {
  DEPLOYER,
  DOMAIN,
  evaluateBinding,
  grantsOnWrong,
  PLACE,
  PROJECT,
  SECRET_KEY,
  TARGET,
  WRONG_DOMAINS,
} from "./lib/bindings.mjs";
import { grantedOn, permissionOf, secretKeyPermissionOf } from "./lib/official.mjs";
import { exportProblem, importBuilt, main, readManifest, readTree } from "./lib/repository.mjs";
import * as scenarios from "./lib/scenarios.mjs";
import {
  activeTests,
  bare,
  find,
  keyOf,
  lineAt,
  parse,
  pathOf,
  sourceOf,
  stringOf,
  walk,
} from "./lib/syntax.mjs";

/** Directories in src/ that declare no cloud resource or binding. */
const SUPPORT = new Set(["Alchemist", "Protocol", "StateStore"]);
/** It compares the entry points of the package, which says nothing about what a resource does. */
const EXPORTS_TEST = "test/exports.test.ts";
const PLACEHOLDER = /not (?:yet )?implemented|\bTODO\b|\bFIXME\b/i;
const ID = /^Aliyun\.(\w+)\.(\w+)$/;
const ACTION = /^[a-z][a-z0-9-]*:[A-Z][A-Za-z0-9]+$/;
/** Text that names one or more actions, also with wildcards. */
const LIKE_ACTION = /^[a-z*][a-z0-9*-]*:[A-Z*?][A-Za-z0-9*?]*$/;
/** The target itself, or what is in it. */
const ON_TARGET = {
  oss: new RegExp(`^${TARGET}(?:/.*)?$`),
  fc: new RegExp(`^functions/${TARGET}$`),
};
/** Services that are the same in every region. The field for it is empty in their names. */
const WITHOUT_REGION = new Set(["alidns"]);
/** What a binding of a service is evaluated for. */
const targetOf = (service) => (service === "alidns" ? DOMAIN : TARGET);
/**
 * Whether `resource` is the one target of a binding, in the form RAM checks `actions` on.
 * Only a target that does not say where it is may be in any region and account. A domain is in
 * the account that deploys unless it says something else.
 */
function isOnTarget(resource, actions, { form, onKey }) {
  const [, service, region, account, name] =
    /^acs:([a-z]+):([^:]*):([^:]*):(.+)$/.exec(resource) ?? [];
  const global = WITHOUT_REGION.has(service);
  const place = form?.placed ? PLACE : { region: "*", account: global ? DEPLOYER : "*" };
  if (region !== (global ? "" : place.region) || account !== place.account) return false;
  return actions.every((action) => {
    if (typeof action !== "string" || action.split(":")[0] !== service) return false;
    const target = onKey.has(action) ? SECRET_KEY : targetOf(service);
    const documented = grantedOn(action, { target, project: PROJECT });
    return documented === undefined ? ON_TARGET[service]?.test(name) : documented === name;
  });
}
const SERVICE_SCOPED = /\/\/ audit:service-scoped \S+/;
/**
 * The few places that handle actions without granting any: the helper all OSS
 * bindings share, whose result this audit evaluates for each of them, and the
 * schemas of policy documents that users write.
 */
const READERS = {
  "src/OSS/BindingHttp.ts": ["[action]"],
  "src/OSS/BucketPolicy.ts": ["actionSchema"],
  "src/RAM/PolicyDocument.ts": ["actionSchema"],
};
const GRANT_HELPER = "src/OSS/BindingHttp.ts";
/** Assuming a role is how hosts get credentials. The role in question is always named. */
const ASSUME_ROLE = "sts:AssumeRole";

/** Resources and bindings a file declares, and declarations it hides from this audit. */
function declarationsIn(path, text) {
  const found = [],
    problems = [];
  walk(parse(text), (node, ancestors) => {
    if (node.type !== "CallExpression") return;
    const callee = pathOf(node.callee);
    if (callee !== "Resource" && callee !== "Binding.Service") return;
    const parent = ancestors.at(-1);
    const name = parent?.type === "VariableDeclarator" ? parent.id.name : undefined;
    const id = stringOf(node.arguments[0]);
    if (!name || !id)
      problems.push(
        `${path}:${lineAt(text, node)} declares a resource or binding in a form this audit cannot read`,
      );
    else found.push({ kind: callee === "Resource" ? "resource" : "binding", name, id, path });
  });
  return { found, problems };
}

/** Whether every value in a list of grants is in sight. */
function isWrittenOut(node) {
  const value = bare(node);
  switch (value.type) {
    case "Literal":
      return true;
    case "ArrayExpression":
      return value.elements.every((e) => e && isWrittenOut(e));
    case "SpreadElement":
      return isWrittenOut(value.argument);
    case "ObjectExpression":
      // The values of statements are checked one by one.
      return value.properties.every(
        (p) => p.type === "Property" && (isStatementField(keyOf(p)) || isWrittenOut(p.value)),
      );
    case "ConditionalExpression":
      return isWrittenOut(value.consequent) && isWrittenOut(value.alternate);
    case "CallExpression":
      return pathOf(value.callee) === "grantsOn" && isWrittenOut(value.arguments[1]);
  }
  return false;
}
const isStatementField = (name) => /^(?:Not)?(?:Action|Resource)$|^action$/.test(name ?? "");

/**
 * Check how a file writes its grants, and list the actions of its bindings.
 * @returns {{ problems: string[], actions: { action: string, scoped: boolean }[] }}
 */
function grantsIn(path, text) {
  const problems = [],
    actions = [];
  const lines = text.split("\n");
  const isBinding = path.endsWith("Http.ts") && path !== GRANT_HELPER;
  const allowed = new Set();
  const refuse = (node, message) => problems.push(`${path}:${lineAt(text, node)} ${message}`);
  walk(parse(text), (node) => {
    if (node.type !== "Property") return;
    const key = keyOf(node);
    if (key === undefined) {
      if (isBinding) refuse(node, "has a computed property, which could hide a grant");
      return;
    }
    if (key === "NotAction" || key === "NotResource")
      return void refuse(node, `grants everything but ${sourceOf(text, node.value)}`);
    const scoped = SERVICE_SCOPED.test(lines[lineAt(text, node) - 2] ?? "");
    const value = bare(node.value);
    const values = value.type === "ArrayExpression" ? value.elements : [value];
    if (key === "Action" || (key === "action" && isBinding)) {
      if (READERS[path]?.includes(sourceOf(text, value))) return;
      for (const item of values) {
        const action = item && stringOf(item);
        if (action === undefined)
          refuse(node, `has a grant that is not written out: ${key} ${sourceOf(text, value)}`);
        else if (!ACTION.test(action)) refuse(node, `grants too much: ${key} "${action}"`);
        else {
          allowed.add(bare(item));
          actions.push({ action, scoped });
        }
      }
    } else if (key === "Resource" && isBinding) {
      for (const item of values) {
        const resource = item && stringOf(item);
        if (resource === undefined ? bare(item ?? value)?.type !== "CallExpression" : !scoped)
          refuse(node, `grants too much or hides it: Resource ${sourceOf(text, value)}`);
      }
    } else if (isBinding && /^(?:policyStatements|grants|optional)$/.test(key))
      if (!isWrittenOut(value))
        refuse(node, `has grants this audit cannot read: ${key} ${sourceOf(text, value)}`);
  });
  // An action in any other place is one step from a grant nobody checked.
  for (const node of find(
    parse(text),
    (n) => n.type === "Literal" || n.type === "TemplateLiteral",
  )) {
    const value = stringOf(node);
    if (!allowed.has(node) && value !== ASSUME_ROLE && LIKE_ACTION.test(value ?? ""))
      refuse(node, `names the action "${value}" outside a grant`);
  }
  return { problems, actions };
}

/** How a binding was called, for a message. @param {import("./lib/bindings.mjs").Case} call */
const howCalled = ({ form, options, omitted }) => {
  const when = form ? ` ${form.when}` : "";
  if (omitted) return when + " without options";
  if (!options) return when + " with undefined as its options";
  const set = Object.entries(options).map(([name, value]) => `${name}: ${JSON.stringify(value)}`);
  return when + (set.length ? ` with ${set.join(" and ")}` : "");
};
/** The options that are on. Any other value has to do what leaving the option out does. */
const enabledIn = (options = {}) =>
  Object.keys(options)
    .filter((name) => options[name] === true)
    .toSorted()
    .join();

/**
 * What the documented requests of a binding need: `actions` on its target, for the services
 * that `permissionOf` knows, and `onKey` on the key of a secret that has one of its own.
 */
function neededBy(id) {
  const [, name] = ID.exec(id) ?? [];
  const service = name === "DNS" ? "alidns" : name?.toLowerCase();
  const operations = Object.entries(scenarios.CALLS)
    .filter(([from]) => scenarios.idOf(from) === id)
    .map(([, { sends }]) => sends.split(" ")[0]);
  const actions = operations.map((operation) => permissionOf(service, operation));
  return {
    actions: name && !actions.includes(undefined) ? new Set(actions) : undefined,
    onKey: new Set(
      operations.flatMap((operation) => secretKeyPermissionOf(service, operation) ?? []),
    ),
  };
}
/** The ways to describe the target of a binding. OSS names have no region or account to give. */
function formsOf(id) {
  const { actions, onKey } = neededBy(id);
  const [action] = actions ?? [];
  const service = action?.split(":")[0] ?? "fc";
  const names = { target: targetOf(service), project: PROJECT };
  const path =
    ID.exec(id)?.[1] === "FC"
      ? "functions/" + TARGET
      : // A queue holds its messages, and only they are what RAM checks.
        action && grantedOn(action, names)?.replace(/\/messages$/, "");
  const region = WITHOUT_REGION.has(service) ? "" : PLACE.region;
  const arn = `acs:${service}:${region}:${PLACE.account}:${path}`;
  const placed = {
    when: "for a target with its resource name",
    fields: { arn, instanceArn: arn, region: PLACE.region },
    placed: true,
  };
  const encrypted = {
    when: "for a secret with a key of its own",
    fields: { encryptionKeyId: SECRET_KEY },
    encrypted: true,
  };
  return [
    ...(path ? [placed] : []),
    ...(onKey.size
      ? [
          encrypted,
          {
            when: "for a secret with its resource name and a key of its own",
            fields: { ...placed.fields, ...encrypted.fields },
            placed: true,
            encrypted: true,
          },
        ]
      : []),
  ];
}

/** What a binding asked for that it should not have, and what it did not ask for. */
function evaluationProblems({ id, path }, cases, actions) {
  /** Each problem, and the first call that has it. The simplest calls come first. */
  const found = new Map();
  const scoped = new Set(actions.filter((a) => a.scoped).map((a) => a.action));
  const { actions: needed, onKey } = neededBy(id);
  /** What it asks for on a target without a key of its own, and on one that has it. */
  const asked = { plain: new Set(), encrypted: new Set() };
  /** Calls that have to ask for the same. */
  const alike = ({ form, options }) => `${form?.when}:${enabledIn(options)}`;
  const expected = new Map(
    cases.flatMap((call) =>
      call.options && Object.values(call.options).every((value) => value === true)
        ? [[alike(call), JSON.stringify(call.statements)]]
        : [],
    ),
  );
  for (const call of cases) {
    const { form, statements } = call;
    const refuse = (problem) => {
      if (!found.has(problem)) found.set(problem, howCalled(call));
    };
    if (expected.get(alike(call)) !== JSON.stringify(statements))
      refuse(`${id} does not treat an option like a missing one when it is not true,`);
    if (!statements.length) refuse(`${id} asks for no permission`);
    for (const statement of statements) {
      const { Effect: effect, Action, Resource, NotAction, NotResource } = statement;
      const names = [Action ?? []].flat();
      for (const action of names) {
        asked[form?.encrypted ? "encrypted" : "plain"].add(action);
        if (typeof action !== "string" || !ACTION.test(action))
          refuse(`${id} asks for the action ${JSON.stringify(action)}`);
      }
      if (effect !== "Allow" || !names.length || NotAction || NotResource)
        refuse(`${id} asks for something else than an action`);
      const resources = [Resource ?? []].flat();
      const everywhere = names.length > 0 && names.every((action) => scoped.has(action));
      if (!resources.length) refuse(`${id} names no resource`);
      for (const resource of resources)
        if (
          !everywhere &&
          !(typeof resource === "string" && isOnTarget(resource, names, { form, onKey }))
        )
          refuse(`${id} asks for ${names} on ${JSON.stringify(resource)}`);
    }
  }
  const problems = [...found].map(([problem, when]) => problem + when);
  const written = new Set(actions.map((a) => a.action));
  const everything = new Set([...asked.plain, ...asked.encrypted]);
  for (const action of everything)
    if (!written.has(action)) problems.push(`${id} asks for ${action}, which ${path} does not say`);
  for (const action of written)
    if (!everything.has(action))
      problems.push(`${path} grants ${action}, which ${id} never asks for`);
  const compare = (some, wanted, when) => {
    for (const action of some)
      if (!wanted.has(action))
        problems.push(`${id} asks for ${action}, which its requests do not need${when}`);
    for (const action of wanted)
      if (!some.has(action))
        problems.push(`${id} does not ask for ${action}, which its requests need${when}`);
  };
  if (needed) compare(asked.plain, needed, "");
  if (needed && onKey.size)
    compare(asked.encrypted, new Set([...needed, ...onKey]), " for a secret with a key of its own");
  return problems;
}

/**
 * @param {{
 *   files: Record<string, string>,
 *   exports: Record<string, { types?: string, import?: string }>,
 *   registered: Record<string, string[]>,
 *   exported: Record<string, { root: string[], subpath: string[], ids: Record<string, string> }>,
 *   evaluated: Record<string, import("./lib/bindings.mjs").Case[] | string>,
 *   unrefused: Record<string, { target: object, statements: any[] }[]>,
 * }} repository `registered` has the functions of each provider, `ids` the
 * resources and bindings a service exports, `evaluated` what each binding
 * asked for, or why it could not be run, and `unrefused` what it asked for on
 * a target that it has to refuse.
 */
export function auditServices({ files, exports, registered, exported, evaluated, unrefused }) {
  const problems = [];
  const sources = Object.entries(files).filter(([path]) => path.startsWith("src/"));
  const tests = Object.entries(files)
    .filter(([path]) => path.endsWith(".test.ts") && path !== EXPORTS_TEST)
    .flatMap(([, text]) => activeTests(text));
  const uses = ({ paths }, service, name) =>
    paths.has(`${service}.${name}`) || paths.has(`Aliyun.${service}.${name}`);

  const declared = [];
  const grants = {};
  for (const [path, text] of sources) {
    const { found, problems: unreadable } = declarationsIn(path, text);
    problems.push(...unreadable);
    declared.push(...found);
    grants[path] = grantsIn(path, text);
    problems.push(...grants[path].problems);
  }
  for (const { path, name, id } of declared) {
    const service = /^src\/(\w+)\//.exec(path)?.[1];
    if (id !== `Aliyun.${service}.${name}`)
      problems.push(`${path}: ${name} should be "Aliyun.${service}.${name}", not "${id}"`);
    else if (SUPPORT.has(service))
      problems.push(`src/${service} declares ${name} but is listed as support code`);
  }

  const services = new Set(sources.flatMap(([path]) => /^src\/(\w+)\//.exec(path)?.[1] ?? []));
  for (const service of [...services].toSorted()) {
    if (SUPPORT.has(service)) continue;
    const own = declared.filter((d) => d.path.startsWith(`src/${service}/`));
    if (!own.length) {
      problems.push(`src/${service} declares no resource or binding`);
      continue;
    }
    const missing = exportProblem(exports, "./" + service, service + "/index");
    if (missing) problems.push(missing);
    if (!files[`src/${service}/index.ts`]) problems.push(`src/${service}/index.ts is missing`);
    const offered = exported[service] ?? { root: [], subpath: [], ids: {} };
    const requireExport = (name) => {
      if (!offered.subpath.includes(name))
        problems.push(`src/${service}/index.ts does not export ${name}`);
      if (!offered.root.includes(name))
        problems.push(`src/index.ts does not export ${service}.${name}`);
    };
    // The built package has the last word on what users can reach.
    for (const [name, id] of Object.entries(offered.ids))
      if (!own.some((d) => d.name === name && d.id === id))
        problems.push(
          `src/${service} exports ${name} (${id}) without a declaration in plain sight`,
        );

    for (const declaration of own) {
      const { kind, name, id, path } = declaration;
      requireExport(name);
      const steps = registered[id];
      if (!steps) problems.push(`src/Providers.ts does not register ${id}`);
      if (kind === "resource") {
        if (steps)
          for (const step of ["read", "reconcile", "delete"])
            if (!steps.includes(step)) problems.push(`The provider of ${id} has no ${step}`);
        if (!tests.some((test) => uses(test, service, name)))
          problems.push(`test/ has no active test with an expect that uses ${service}.${name}`);
        continue;
      }
      requireExport(name + "Http");
      const titled = tests.filter(({ titles }) =>
        titles.some((title) => title === name || title === `${service}.${name}`),
      );
      if (!titled.some((test) => uses(test, service, name)))
        problems.push(
          `test/ has no describe("${name}") block with an active test that uses ${service}.${name}`,
        );
      const implementation = `src/${service}/${name}Http.ts`;
      if (!grants[implementation]) problems.push(`${path}: ${implementation} is missing`);
      for (const { target, statements } of unrefused[id] ?? [])
        problems.push(
          `${id} takes ${JSON.stringify(target)} and asks for ${JSON.stringify(statements.map(({ Resource }) => Resource).flat())}`,
        );
      const cases = evaluated[id];
      if (!Array.isArray(cases))
        problems.push(`${id} could not be run: ${cases ?? "it has no implementation"}`);
      else
        problems.push(
          ...evaluationProblems(
            { id, path: implementation },
            cases,
            grants[implementation]?.actions ?? [],
          ),
        );
    }
    for (const [path, text] of sources)
      if (path.startsWith(`src/${service}/`))
        for (const node of find(parse(text), (n) => n.type === "Literal"))
          if (PLACEHOLDER.test(stringOf(node) ?? ""))
            problems.push(`${path}:${lineAt(text, node)} is a placeholder`);
  }
  const known = new Set(declared.map((d) => d.id));
  for (const id of Object.keys(registered))
    if (!known.has(id))
      problems.push(`src/Providers.ts registers ${id}, which no service declares`);
  const count = (kind) => declared.filter((d) => d.kind === kind).length;
  return { problems, resources: count("resource"), bindings: count("binding") };
}

/** The ID of a resource or binding, by the shape Alchemy gives them. */
const idOf = (value) => {
  if (typeof value !== "function") return;
  const id = value.Type ?? value.key;
  return typeof id === "string" && ID.test(id) ? id : undefined;
};
/** The repository as {@link auditServices} wants it. */
export async function collect() {
  const root = await importBuilt("dist/index.js");
  const { exports } = readManifest();
  const environment = Layer.succeed(root.AliyunEnvironment, () => Effect.die("no cloud here"));
  const context = await Effect.runPromise(
    Effect.scoped(Layer.build(root.resources.pipe(Layer.provide(environment)))),
  );
  const registered = {};
  for (const [id, provider] of context.mapUnsafe)
    if (ID.test(id))
      registered[id] = Object.keys(provider).filter((step) => typeof provider[step] === "function");

  const files = { ...readTree("src", ".ts"), ...readTree("test", ".ts") };
  const exported = {},
    evaluated = {},
    unrefused = {};
  // The bindings run without a cloud, but in an account.
  const deployer = Layer.succeed(root.AliyunEnvironment, () =>
    Effect.succeed({ accountId: Effect.succeed(DEPLOYER) }),
  );
  for (const [subpath, target] of Object.entries(exports)) {
    const service = subpath.slice(2);
    if (!target.import || !files[`src/${service}/index.ts`]) continue;
    const module = await importBuilt(target.import);
    const ids = {};
    for (const [name, value] of Object.entries(module)) if (idOf(value)) ids[name] = idOf(value);
    exported[service] = {
      subpath: Object.keys(module),
      // A copy is not the same resource, so only the same value counts.
      root: Object.keys(module).filter((name) => root[service]?.[name] === module[name]),
      ids,
    };
    for (const [name, id] of Object.entries(ids)) {
      if (module[name].Type || !module[name + "Http"]) continue;
      const layer = Layer.merge(module[name + "Http"], deployer);
      evaluated[id] = await evaluateBinding(module[name], layer, formsOf(id)).catch(String);
      if (service === "DNS")
        unrefused[id] = await grantsOnWrong(module[name], layer, WRONG_DOMAINS);
    }
  }
  return { files, exports, registered, exported, evaluated, unrefused };
}

await main(import.meta, "audit-services", async () => {
  const repository = await collect();
  const { problems, resources, bindings } = auditServices(repository);
  const cases = Object.values(repository.evaluated).flat().length;
  return {
    problems,
    summary: `${resources} resources and ${bindings} bindings are complete. The bindings ask for what they say in all ${cases} ways to call them.`,
  };
});
