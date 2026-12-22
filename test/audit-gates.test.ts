// Mutation tests of the audit commands. Each one breaks a copy of the
// repository in one way, builds it and runs the real command on it. A gate that
// can be passed with one of these mistakes checks nothing.
import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(import.meta.dirname, "..");
const COPIED = ["src", "test", "scripts", "package.json", "tsconfig.build.json"];

const run = (cwd: string, ...args: string[]) =>
  new Promise<{ code: number; output: string }>((done) => {
    execFile(process.execPath, args, { cwd, maxBuffer: 1 << 26 }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : -1) : 0;
      done({ code, output: stdout + stderr });
    });
  });
type Audit = "audit-services" | "audit-protocol";
/** `from` is replaced by `to`. A file that does not exist yet starts out empty, with `from: ""`. */
type Change = { path: string; from: string; to: string };

/** Run an audit on a changed copy, the way `pnpm audit:…` runs it. */
async function audit(name: Audit, changes: readonly Change[]) {
  const copy = await realpath(await mkdtemp(join(tmpdir(), "alchemy-aliyun-audit-")));
  try {
    for (const path of COPIED) await cp(join(root, path), join(copy, path), { recursive: true });
    await symlink(join(root, "node_modules"), join(copy, "node_modules"), "dir");
    for (const { path, from, to } of changes) {
      const text = from === "" ? "" : await readFile(join(copy, path), "utf8");
      // A change that no longer fits the source would prove nothing.
      if (from !== "" && text.split(from).length !== 2) throw Error(`${path} has not one: ${from}`);
      await writeFile(
        join(copy, path),
        text.replace(from, () => to),
      );
    }
    // The mistake has to be one the compiler accepts.
    const built = await run(copy, "node_modules/typescript/bin/tsc", "-p", "tsconfig.build.json");
    expect(built).toEqual({ code: 0, output: "" });
    return await run(copy, `scripts/${name}.mjs`);
  } finally {
    await rm(copy, { recursive: true, force: true });
  }
}

const GET = "src/OSS/GetObjectHttp.ts";
const GRANT = 'grants: [{ action: "oss:GetObject", on: "objects" }],';
const INVOKE = "src/FC/InvokeFunctionHttp.ts";
const CLIENT = "src/Protocol/client.ts";
const BINDING = "src/OSS/BindingHttp.ts";
const COPY = "src/OSS/CopyObjectHttp.ts";
const MNS = "src/Protocol/mns.ts";
const SLS = "src/Protocol/sls.ts";
/** Give every OSS binding a wildcard, put together so that no text shows it, on one condition. */
const wideWhen = (condition: string): Change => ({
  path: BINDING,
  from: "...options.grants,",
  to: `...options.grants,
            ...(${condition} ? [{ action: ["oss", "*"].join(":"), on: "objects" as const }] : []),`,
});
const importOf = (path: string) => ({ path, from: 'import { Effect, Layer } from "effect";' });
const define = (path: string, code: string): Change => ({
  ...importOf(path),
  to: `import { Effect, Layer } from "effect";\n${code}`,
});

const mutations: Record<
  Audit,
  [name: string, changes: readonly Change[], problems: readonly (string | RegExp)[]][]
> = {
  "audit-services": [
    [
      "a wildcard action in a constant that a binding refers to",
      [
        define(GET, 'const wide = "oss:*";'),
        { path: GET, from: GRANT, to: 'grants: [{ action: wide, on: "objects" }],' },
      ],
      [
        /GetObjectHttp\.ts:\d+ has a grant that is not written out: action wide/,
        /GetObjectHttp\.ts:\d+ names the action "oss:\*" outside a grant/,
        'Aliyun.OSS.GetObject asks for the action "oss:*"',
      ],
    ],
    [
      "a wildcard action in a whole grant that a binding refers to",
      [
        define(GET, 'const all = [{ action: "oss:*", on: "objects" }] as const;'),
        { path: GET, from: GRANT, to: "grants: all," },
      ],
      [
        /has grants this audit cannot read: grants all/,
        'Aliyun.OSS.GetObject asks for the action "oss:*"',
      ],
    ],
    [
      "a wildcard put together so that no text shows it",
      [
        define(INVOKE, 'const wide = ["fc", "*"].join(":");'),
        { path: INVOKE, from: 'Action: ["fc:InvokeFunction"]', to: "Action: [wide]" },
      ],
      [
        /InvokeFunctionHttp\.ts:\d+ has a grant that is not written out: Action \[wide\]/,
        'Aliyun.FC.InvokeFunction asks for the action "fc:*"',
      ],
    ],
    [
      "an action computed at runtime, even one that is not too wide",
      [
        {
          path: GET,
          from: GRANT,
          to: 'grants: [{ action: "oss:" + (process.env.ACTION ?? "GetObject"), on: "objects" }],',
        },
      ],
      [/GetObjectHttp\.ts:\d+ has a grant that is not written out: action "oss:" \+/],
    ],
    [
      "a grant that arrives through a spread",
      [
        define(GET, 'const more = [{ action: "oss:PutObject", on: "objects" }] as const;'),
        {
          path: GET,
          from: GRANT,
          to: 'grants: [{ action: "oss:GetObject", on: "objects" }, ...more],',
        },
      ],
      [/has grants this audit cannot read: grants/],
    ],
    [
      "a binding on every function instead of the one it names",
      [
        {
          path: INVOKE,
          from: 'fcArn("*", "*", "functions/" + String(fn.functionName))',
          to: 'fcArn("*", "*", ["functions", fn.functionName && "*"].join("/"))',
        },
      ],
      ['asks for fc:InvokeFunction on "acs:fc:*:*:functions/*"'],
    ],
    [
      "shared code that gives every OSS binding all buckets",
      [
        {
          path: "src/OSS/BindingHttp.ts",
          from: 'ossArn(name, on === "objects" ? "*" : undefined)',
          to: 'ossArn(name && "*", on === "objects" ? "*" : undefined)',
        },
      ],
      [
        'Aliyun.OSS.GetObject asks for oss:GetObject on "acs:oss:*:*:*/*"',
        'Aliyun.OSS.ListObjectsV2 asks for oss:ListObjects on "acs:oss:*:*:*"',
      ],
    ],
    [
      "shared code that adds an action of its own",
      [
        {
          path: "src/OSS/BindingHttp.ts",
          from: "Action: [action],",
          to: 'Action: [action, "oss:PutObject"],',
        },
      ],
      [
        /BindingHttp\.ts:\d+ has a grant that is not written out/,
        "Aliyun.OSS.HeadObject asks for oss:PutObject, which src/OSS/HeadObjectHttp.ts does not say",
      ],
    ],
    [
      "a wildcard for an option that is explicitly false",
      [wideWhen("(choices as Record<string, unknown>).versioned === false")],
      [
        'Aliyun.OSS.GetObject asks for the action "oss:*" with versioned: false',
        "Aliyun.OSS.GetObject does not treat an option like a missing one when it is not true, with versioned: false",
        // Also for a binding that has no such option.
        'Aliyun.OSS.PutObject asks for the action "oss:*" with versioned: false',
      ],
    ],
    [
      "a wildcard for an option that is explicitly undefined",
      [
        wideWhen(
          '"versioned" in choices && (choices as Record<string, unknown>).versioned === undefined',
        ),
      ],
      ['Aliyun.OSS.GetObject asks for the action "oss:*" with versioned: undefined'],
    ],
    [
      "a wildcard for two options together",
      [
        wideWhen(
          "(choices as Record<string, unknown>).versioned === true && (choices as Record<string, unknown>).includeListObjects === false",
        ),
      ],
      [
        /Aliyun\.OSS\.HeadObject asks for the action "oss:\*" with (versioned: true|includeListObjects: false) and /,
      ],
    ],
    [
      "a grant for a call without options",
      [
        {
          path: BINDING,
          from: "choices: { readonly [K in Option]?: boolean } = {},",
          to: "choices: { readonly [K in Option]?: boolean } = { versioned: true } as {},",
        },
      ],
      [
        "Aliyun.OSS.GetObject does not treat an option like a missing one when it is not true, without options",
      ],
    ],
    [
      "a wildcard for a call with nothing but the bucket",
      [wideWhen("arguments.length === 1")],
      [
        'Aliyun.OSS.GetObject asks for the action "oss:*" without options',
        'Aliyun.OSS.PutObject asks for the action "oss:*" without options',
      ],
    ],
    [
      "a wildcard for a copy with nothing but the two buckets",
      [
        {
          path: COPY,
          from: "policyStatements: [",
          to: `policyStatements: [
            ...(arguments.length === 2
              ? grantsOn(source, [{ action: ["oss", "*"].join(":"), on: "objects" }])
              : []),`,
        },
      ],
      ['Aliyun.OSS.CopyObject asks for the action "oss:*" without options'],
    ],
    [
      "a wildcard for undefined in the place of the options",
      [wideWhen("arguments.length === 2 && arguments[1] === undefined")],
      ['Aliyun.OSS.GetObject asks for the action "oss:*" with undefined as its options'],
    ],
    [
      "options that count as on when they are text",
      [{ path: BINDING, from: "choices[name as Option] === true", to: "choices[name as Option]" }],
      [
        'Aliyun.OSS.DeleteObject does not treat an option like a missing one when it is not true, with versioned: "false"',
      ],
    ],
    [
      "an option that counts as on when it is false",
      [{ path: COPY, from: "options.versioned === true", to: "options.versioned !== undefined" }],
      [
        "Aliyun.OSS.CopyObject does not treat an option like a missing one when it is not true, with versioned: false",
      ],
    ],
    [
      "a binding that hides which options it has",
      [wideWhen('Object.keys(choices).join() === "wide"')],
      [
        "Aliyun.OSS.GetObject could not be run: Error: it lists its options, so nobody can tell which ones there are",
      ],
    ],
    [
      "a KMS binding that may also open what it closes",
      [
        {
          path: "src/KMS/EncryptHttp.ts",
          from: 'Action: ["kms:Encrypt"]',
          to: 'Action: ["kms:Encrypt", "kms:Decrypt"]',
        },
      ],
      ["Aliyun.KMS.Encrypt asks for kms:Decrypt, which its requests do not need"],
    ],
    [
      "a batch of messages that asks for an action of its own",
      [
        {
          path: "src/MNS/BatchSendMessageHttp.ts",
          from: 'Action: ["mns:SendMessage"]',
          to: 'Action: ["mns:BatchSendMessage"]',
        },
      ],
      [
        "Aliyun.MNS.BatchSendMessage asks for mns:BatchSendMessage, which its requests do not need",
        "Aliyun.MNS.BatchSendMessage does not ask for mns:SendMessage, which its requests need",
      ],
    ],
    [
      "bindings on every secret instead of the one they name",
      [
        {
          path: "src/KMS/api.ts",
          from: '"secret/" + String(secret.secretName)',
          to: '"secret/" + String(secret.secretName && "*")',
        },
      ],
      [
        'Aliyun.KMS.GetSecretValue asks for kms:GetSecretValue on "acs:kms:*:*:secret/*"',
        'Aliyun.KMS.PutSecretValue asks for kms:PutSecretValue on "acs:kms:*:*:secret/*"',
      ],
    ],
    [
      "bindings on a queue instead of its messages",
      [
        {
          path: "src/MNS/api.ts",
          from: 'queue.arn ?? mnsArn("*", "*", "/queues/"',
          to: 'queue.arn ?? mnsArn("*", "*", "queues/"',
        },
      ],
      [
        'Aliyun.MNS.SendMessage asks for mns:SendMessage on "acs:mns:*:*:queues/',
        'Aliyun.MNS.ReceiveMessage asks for mns:ReceiveMessage on "acs:mns:*:*:queues/',
        'Aliyun.MNS.DeleteMessage asks for mns:DeleteMessage on "acs:mns:*:*:queues/',
      ],
    ],
    [
      "bindings on every logstore of a project",
      [
        {
          path: "src/SLS/api.ts",
          from: "logstoreResource(String(store.projectName), String(store.logstoreName))",
          to: 'logstoreResource(String(store.projectName), String(store.logstoreName && "*"))',
        },
      ],
      [
        /Aliyun\.SLS\.PutLogs asks for log:PostLogStoreLogs on "acs:log:\*:\*:project\/[\w-]+\/logstore\/\*"/,
        /Aliyun\.SLS\.GetLogs asks for log:GetLogStoreLogs on /,
      ],
    ],
    [
      "a wildcard for a queue inside a VPC",
      [
        {
          path: "src/MNS/PublishMessageHttp.ts",
          from: 'Action: ["mns:PublishMessage"],',
          to: 'Action: [internal ? ["mns", "*"].join(":") : "mns:PublishMessage"],',
        },
      ],
      [
        /PublishMessageHttp\.ts:\d+ has a grant that is not written out: Action/,
        'Aliyun.MNS.PublishMessage asks for the action "mns:*" with internal: true',
      ],
    ],
    [
      "an endpoint option that counts as on when it is text, and widens a grant",
      [
        {
          path: "src/MNS/ReceiveMessageHttp.ts",
          from: "Resource: [queueMessagesArn(queue)],",
          to: 'Resource: [options.internal ? "*" : queueMessagesArn(queue)],',
        },
      ],
      [
        'Aliyun.MNS.ReceiveMessage asks for mns:ReceiveMessage on "*" with internal: true',
        'Aliyun.MNS.ReceiveMessage does not treat an option like a missing one when it is not true, with internal: "false"',
      ],
    ],
    [
      "a registry login for every instance",
      [
        {
          path: "src/CR/GetAuthorizationTokenHttp.ts",
          from: "Resource: [instanceArn(instance)],",
          to: 'Resource: ["*"],',
        },
      ],
      [
        /GetAuthorizationTokenHttp\.ts:\d+ grants too much or hides it/,
        'Aliyun.CR.GetAuthorizationToken asks for cr:GetAuthorizationToken on "*"',
      ],
    ],
    [
      "a key, a function and a registry in any region and account, although each says where it is",
      [
        {
          path: "src/KMS/api.ts",
          from: 'key.arn ?? kmsArn("*", "*", "key/" + String(key.keyId));',
          to: 'kmsArn("*", "*", "key/" + String(key.keyId));',
        },
        { path: INVOKE, from: "fn.arn ?? fcArn(", to: "fcArn(" },
        { path: "src/CR/api.ts", from: "target.instanceArn ?? crArn(", to: "crArn(" },
      ],
      [
        ...["Encrypt", "Decrypt", "GenerateDataKey"].map(
          (name) =>
            `Aliyun.KMS.${name} asks for kms:${name} on "acs:kms:*:*:key/audit-target" for a target with its resource name`,
        ),
        'Aliyun.FC.InvokeFunction asks for fc:InvokeFunction on "acs:fc:*:*:functions/audit-target" for a target with its resource name',
        'Aliyun.CR.GetAuthorizationToken asks for cr:GetAuthorizationToken on "acs:cr:*:*:instance/audit-target" for a target with its resource name',
      ],
    ],
    [
      "a topic in any region, and a logstore in any account",
      [
        {
          path: "src/MNS/api.ts",
          from: '"/topics/" + String(topic.topicName)),\n    (arn) => arn + "/messages",',
          to: '"/topics/" + String(topic.topicName)),\n    (arn) => arn.replace(/^acs:mns:[^:]+/, "acs:mns:*") + "/messages",',
        },
        {
          path: "src/SLS/api.ts",
          from: "store.arn ??\n",
          to: '(typeof store.arn === "string"\n    ? store.arn.replace(/:\\d+:project/, ":*:project")\n    : store.arn) ??\n',
        },
      ],
      [
        'Aliyun.MNS.PublishMessage asks for mns:PublishMessage on "acs:mns:*:1234567890:/topics/audit-target/messages" for a target with its resource name',
        'Aliyun.SLS.PutLogs asks for log:PostLogStoreLogs on "acs:log:audit-region:*:project/audit-project/logstore/audit-target" for a target with its resource name',
      ],
    ],
    [
      "the key of a secret in any region or account",
      [
        {
          path: "src/KMS/api.ts",
          from: "acsArn({ ...parseAcsArn(arn), resource:",
          to: 'acsArn({ ...parseAcsArn(arn), region: "*", accountId: "*", resource:',
        },
      ],
      [
        'Aliyun.KMS.GetSecretValue asks for kms:Decrypt on "acs:kms:*:*:key/audit-secret-key" for a secret with its resource name and a key of its own',
        'Aliyun.KMS.PutSecretValue asks for kms:GenerateDataKey on "acs:kms:*:*:key/audit-secret-key" for a secret with its resource name and a key of its own',
      ],
    ],
    [
      "every key for a secret that has one of its own",
      [
        {
          path: "src/KMS/api.ts",
          from: 'resource: "key/" + (idOf(String(key)) ?? key) }),',
          to: 'resource: "key/" + (key && "*") }),',
        },
      ],
      [
        'Aliyun.KMS.GetSecretValue asks for kms:Decrypt on "acs:kms:*:*:key/*" for a secret with a key of its own',
        'Aliyun.KMS.PutSecretValue asks for kms:GenerateDataKey on "acs:kms:audit-region:1234567890:key/*" for a secret with its resource name and a key of its own',
      ],
    ],
    [
      "a permission on a key for a secret that has none of its own",
      [
        {
          path: "src/KMS/api.ts",
          from: 'return typeof secret.encryptionKeyId === "string" && secret.encryptionKeyId !== "";',
          to: "return true;",
        },
      ],
      [
        "Aliyun.KMS.GetSecretValue asks for kms:Decrypt, which its requests do not need",
        "Aliyun.KMS.PutSecretValue asks for kms:GenerateDataKey, which its requests do not need",
      ],
    ],
    [
      "a secret whose key is left out",
      [
        {
          path: "src/KMS/api.ts",
          from: 'return typeof secret.encryptionKeyId === "string" && secret.encryptionKeyId !== "";',
          to: "return false;",
        },
      ],
      [
        "Aliyun.KMS.GetSecretValue does not ask for kms:Decrypt, which its requests need for a secret with a key of its own",
        "Aliyun.KMS.PutSecretValue does not ask for kms:GenerateDataKey, which its requests need for a secret with a key of its own",
      ],
    ],
    [
      "bindings on every domain of an account",
      [
        {
          path: "src/DNS/api.ts",
          from: '"domain/" + name)',
          to: '"domain/*")',
        },
      ],
      [
        'Aliyun.DNS.DescribeDomainRecords asks for alidns:DescribeDomainRecords on "acs:alidns::9876543210:domain/*"',
        'Aliyun.DNS.AddDomainRecord asks for alidns:AddDomainRecord on "acs:alidns::1234567890:domain/*" for a target with its resource name',
      ],
    ],
    [
      "a domain in any account",
      [
        {
          path: "src/DNS/api.ts",
          from: "Output.map(deployAccount, arnIn)",
          to: 'arnIn("*")',
        },
      ],
      [
        'Aliyun.DNS.DescribeDomainRecords asks for alidns:DescribeDomainRecords on "acs:alidns::*:domain/audit-target.example"',
        'Aliyun.DNS.AddDomainRecord asks for alidns:AddDomainRecord on "acs:alidns::*:domain/audit-target.example"',
      ],
    ],
    [
      "a domain in another account than it says",
      [
        {
          path: "src/DNS/api.ts",
          from: "accountId === undefined ? Output.map(deployAccount, arnIn) : arnIn(accountId)",
          to: "Output.map(deployAccount, arnIn)",
        },
      ],
      [
        'Aliyun.DNS.AddDomainRecord asks for alidns:AddDomainRecord on "acs:alidns::9876543210:domain/audit-target.example" for a target with its resource name',
      ],
    ],
    [
      "a domain by a name that is a wildcard",
      [
        {
          path: "src/DNS/api.ts",
          from: '!z.hostname().safeParse(name).success || !name.includes(".") || name.endsWith(".")',
          to: "name.length > 253",
        },
      ],
      ["DescribeDomainRecords", "AddDomainRecord"].flatMap((name) => [
        `Aliyun.DNS.${name} takes {"domainName":"*"} and asks for ["acs:alidns::9876543210:domain/*"]`,
        `Aliyun.DNS.${name} takes {"domainName":"*.example"} and asks for ["acs:alidns::9876543210:domain/*.example"]`,
        `Aliyun.DNS.${name} takes {"domainName":""} and asks for ["acs:alidns::9876543210:domain/"]`,
      ]),
    ],
    [
      "a domain by an arn that nobody checked",
      [
        {
          path: "src/DNS/api.ts",
          from: "const { name, accountId } = parseReference(domain);\n",
          to: "if (domain.arn) return domain.arn;\n  const { name, accountId } = parseReference(domain);\n",
        },
      ],
      ["*", "acs:alidns::1234567890:domain/*", "acs:alidns::*:domain/audit-target.example"].map(
        (arn) =>
          `Aliyun.DNS.AddDomainRecord takes {"domainName":"audit-target.example","arn":"${arn}"} and asks for ["${arn}"]`,
      ),
    ],
    [
      "a binding that may also delete what it adds",
      [
        {
          path: "src/DNS/AddDomainRecordHttp.ts",
          from: 'Action: ["alidns:AddDomainRecord"]',
          to: 'Action: ["alidns:AddDomainRecord", "alidns:DeleteDomainRecord"]',
        },
      ],
      [
        "Aliyun.DNS.AddDomainRecord asks for alidns:DeleteDomainRecord, which its requests do not need",
      ],
    ],
    [
      "a binding that is not among the layers of its service",
      [{ path: "src/MNS/index.ts", from: 'export * from "./DeleteMessageHttp.js";\n', to: "" }],
      ["src/MNS/index.ts does not export DeleteMessageHttp"],
    ],
    [
      "an exported resource without a registration or a test",
      [
        {
          path: "src/FC/Layer.ts",
          from: "",
          to: `import { Resource } from "alchemy/Resource";
export type Layer = Resource<"Aliyun.FC.Layer", { name: string }, { name: string }>;
export const Layer = Resource<Layer>("Aliyun.FC.Layer");
`,
        },
        {
          path: "src/FC/index.ts",
          from: 'export * from "./Alias.js";',
          to: 'export * from "./Alias.js";\nexport * from "./Layer.js";',
        },
      ],
      [
        "src/Providers.ts does not register Aliyun.FC.Layer",
        "test/ has no active test with an expect that uses FC.Layer",
      ],
    ],
    [
      "an exported resource that src/ declares in a roundabout way",
      [
        {
          path: "src/FC/Alias.ts",
          from: 'export const Alias = Resource<Alias>("Aliyun.FC.Alias");',
          to: `export const Alias = Resource<Alias>("Aliyun.FC.Alias");
const declare = Resource;
export const Hidden = declare<Resource<"Aliyun.FC.Hidden", {}, {}>>("Aliyun.FC.Hidden");`,
        },
      ],
      ["src/FC exports Hidden (Aliyun.FC.Hidden) without a declaration in plain sight"],
    ],
    [
      "a resource that lost its registration",
      [{ path: "src/Providers.ts", from: "\n  userGroupProvider,", to: "" }],
      ["src/Providers.ts does not register Aliyun.RAM.Group"],
    ],
    ...(
      [
        ["  groupProvider,\n", "eipProvider", "VPC.Eip"],
        ["  bucketPolicyProvider,\n", "bucketEventSourceProvider", "OSS.BucketEventSource"],
        ["", "dnsDomainProvider", "DNS.Domain"],
        ["  postgresProvider,\n", "instanceProvider", "KVStore.Instance"],
      ] as const
    ).map(([before, layer, name]): (typeof mutations)["audit-services"][number] => [
      `${name} without its registration`,
      [{ path: "src/Providers.ts", from: `${before}  ${layer},\n`, to: before }],
      [`src/Providers.ts does not register Aliyun.${name}`],
    ]),
    [
      "a cache whose tests are all skipped",
      [
        {
          path: "test/kvstore.test.ts",
          from: 'describe("KVStore.Instance"',
          to: 'describe.skip("KVStore.Instance"',
        },
      ],
      ["test/ has no active test with an expect that uses KVStore.Instance"],
    ],
    [
      "a resource whose only tests are skipped",
      [
        {
          path: "test/dns.test.ts",
          from: 'it(\n  "changes a DNS.RecordSet',
          to: 'it.skip(\n  "changes a DNS.RecordSet',
        },
      ],
      ["test/ has no active test with an expect that uses DNS.RecordSet"],
    ],
  ],
  "audit-protocol": [
    [
      'the version "1999-01-01" on every signed request',
      [{ path: CLIENT, from: "version: version[service],", to: 'version: "1999-01-01",' }],
      [
        "GetCallerIdentity uses API version 1999-01-01, documented as sts 2015-04-01",
        "CreateRole uses API version 1999-01-01, documented as ram 2015-05-01",
        "CreateVpc uses API version 1999-01-01, documented as vpc 2016-04-28",
        "CreateSecurityGroup uses API version 1999-01-01, documented as ecs 2014-05-26",
        "CreateDBInstance uses API version 1999-01-01, documented as rds 2014-08-15",
        "AddDomainRecord uses API version 1999-01-01, documented as alidns 2015-01-09",
        "CreateFunction uses API version 1999-01-01, documented as fc 2023-03-30",
      ],
    ],
    ...(
      [
        ["sts", "2015-04-01", "AssumeRole"],
        ["ram", "2015-05-01", "GetGroup"],
        ["fc", "2023-03-30", "InvokeFunction"],
        ["kms", "2016-01-20", "DescribeKey"],
        ["cas", "2020-04-07", "UploadUserCertificate"],
        ["cr", "2018-12-01", "CreateNamespace"],
        ["kvstore", "2015-01-01", "CreateInstance"],
        ["alidns", "2015-01-09", "AddDomain"],
      ] as const
    ).map(([service, version, action]): (typeof mutations)["audit-protocol"][number] => [
      `the version "1999-01-01" for ${service} alone`,
      [{ path: CLIENT, from: `${service}: "${version}"`, to: `${service}: "1999-01-01"` }],
      [`${action} uses API version 1999-01-01, documented as ${service} ${version}`],
    ]),
    [
      "a version that is changed after signing",
      [
        {
          path: CLIENT,
          from: "headers: request.headers,",
          to: 'headers: { ...request.headers, "x-acs-version": version.ram },',
        },
      ],
      [
        "CreateVpc uses API version 2015-05-01, documented as vpc 2016-04-28",
        "vpc CreateVpc in cn-hongkong is not signed as documented: SignatureDoesNotMatch",
      ],
    ],
    [
      "a host that is not the one that was signed",
      [
        {
          path: CLIENT,
          from: '"https://" + host) +\n            request.path +',
          to: '"https://" + host.replace("ram", "ims")) +\n            request.path +',
        },
      ],
      [
        "CreateRole goes to ims.aliyuncs.com, documented as ram.aliyuncs.com",
        "ram CreateRole in cn-hongkong is not signed as documented: SignatureDoesNotMatch",
      ],
    ],
    [
      "the wrong method for an RPC operation",
      [
        {
          path: CLIENT,
          from: 'method: "POST",\n      form: params,',
          to: 'method: "PUT",\n      form: params,',
        },
      ],
      ["DescribeDomains is sent as PUT /, documented as POST"],
    ],
    [
      "the wrong path for one FC operation",
      [{ path: "src/FC/Alias.ts", from: '+ "/aliases";', to: '+ "/alias";' }],
      ["CreateAlias is sent as POST /2023-03-30/functions/audit/alias, documented as POST"],
    ],
    [
      "an ACS3 signature that leaves the query out",
      [{ path: "src/Protocol/acs3.ts", from: "    path,\n    query,", to: '    path,\n    "",' }],
      ["ram CreateRole in cn-hongkong is not signed as documented: SignatureDoesNotMatch"],
    ],
    [
      "an OSS host inside the region for requests from outside",
      [
        {
          path: "src/Region.ts",
          from: 'oss-${r}${internal ? "-internal" : ""}',
          to: 'oss-${r}${internal ? "" : "-internal"}',
        },
      ],
      [
        "src/Region.ts: oss is oss-cn-hongkong-internal.aliyuncs.com, documented as oss-cn-hongkong.aliyuncs.com",
        "Aliyun.OSS.GetObject in cn-hongkong goes to audit-bucket.oss-cn-hongkong-internal.aliyuncs.com",
      ],
    ],
    [
      "HEAD instead of GET for an object",
      [{ path: GET, from: 'c.oss(bucket, "GET",', to: 'c.oss(bucket, "HEAD",' }],
      [
        "Aliyun.OSS.GetObject in cn-hongkong sends HeadObject HEAD /a%20folder/one%2Btwo.txt, documented as GetObject GET /a%20folder/one%2Btwo.txt",
        "Aliyun.OSS.GetObject of a version in ap-southeast-1 sends HeadObject HEAD ",
      ],
    ],
    [
      "GET instead of HEAD for an object",
      [{ path: "src/OSS/object.ts", from: '"HEAD"', to: '"GET"' }],
      [
        "Aliyun.OSS.HeadObject in cn-hongkong sends GetObject GET /a%20folder/one%2Btwo.txt, documented as HeadObject HEAD /",
        "Aliyun.OSS.BucketObject in cn-hongkong does not send HeadObject HEAD /a%20folder/one.txt",
      ],
    ],
    [
      "a byte order mark in the empty body of a GET",
      [
        {
          path: CLIENT,
          from: "        body === undefined\n          ? req",
          to: `        body === undefined
          ? action === "OSS GET"
            ? Request.bodyUint8Array(req, new Uint8Array([0xef, 0xbb, 0xbf]))
            : req`,
        },
      ],
      [
        'Aliyun.OSS.GetObject in cn-hongkong sends the body 3 bytes "\\xef\\xbb\\xbf", documented as 0 bytes ""',
        'Aliyun.OSS.ListObjectsV2 in ap-southeast-1 sends the body 3 bytes "\\xef\\xbb\\xbf"',
      ],
    ],
    [
      "a delete that loses the version",
      [
        {
          path: "src/OSS/DeleteObjectHttp.ts",
          from: '"DELETE", { versionId }',
          to: '"DELETE", { versionId: versionId && undefined }',
        },
      ],
      [
        "Aliyun.OSS.DeleteObject of a version in cn-hongkong sends DeleteObject DELETE /a%20folder/one%2Btwo.txt, documented as DeleteObject DELETE /a%20folder/one%2Btwo.txt?versionId=CAEQ%2F1%2B2%3D",
      ],
    ],
    [
      "a copy that loses its source",
      [{ path: COPY, from: '"x-oss-copy-source":', to: '"x-oss-meta-source":' }],
      [
        "Aliyun.OSS.CopyObject in cn-hongkong sends PutObject PUT /copy.txt, documented as CopyObject PUT /copy.txt",
        /Aliyun\.OSS\.CopyObject in cn-hongkong sends the headers .*documented as \[\["x-oss-copy-source",/,
      ],
    ],
    [
      "a copy into the source bucket",
      [{ path: COPY, from: "target.name,\n", to: "origin.name,\n" }],
      [
        "Aliyun.OSS.CopyObject in cn-hongkong sends to the bucket audit-bucket, documented as audit-copy",
      ],
    ],
    [
      "an upload that drops the protection against overwriting",
      [
        {
          path: "src/OSS/object.ts",
          from: 'headers["x-oss-forbid-overwrite"] = "true"',
          to: 'headers["x-oss-object-acl"] = "public-read"',
        },
      ],
      [
        /Aliyun\.OSS\.PutObject with every setting in cn-hongkong sends the headers .*"x-oss-object-acl","public-read".*documented as .*"x-oss-forbid-overwrite","true"/,
      ],
    ],
    [
      "a list with another prefix",
      [
        {
          path: "src/OSS/ListObjectsV2Http.ts",
          from: "prefix: request?.prefix,",
          to: "prefix: request?.startAfter,",
        },
      ],
      [
        /Aliyun\.OSS\.ListObjectsV2 with every parameter in cn-hongkong sends ListObjectsV2 GET \S*prefix=a%20folder%2Fb\S*, documented as/,
      ],
    ],
    [
      "a signed URL for a version that names none",
      [
        {
          path: "src/OSS/PresignGetObjectHttp.ts",
          from: "versionId: request.versionId,",
          to: "",
        },
      ],
      [
        /Aliyun\.OSS\.PresignGetObject of a version in cn-hongkong sends GetObject GET .*documented as .*versionId=/,
      ],
    ],
    [
      "a signed URL for another method",
      [{ path: "src/OSS/PresignPutObjectHttp.ts", from: 'method: "PUT"', to: 'method: "GET"' }],
      [
        "Aliyun.OSS.PresignPutObject in cn-hongkong is not signed as documented: SignatureDoesNotMatch",
      ],
    ],
    [
      "a bucket setting that is sent to another one",
      [{ path: "src/OSS/Bucket.ts", from: '{ encryption: "" },', to: '{ versioning: "" },' }],
      [
        "Aliyun.OSS.Bucket in cn-hongkong sends PutBucketVersioning PUT /?versioning, which is none of its operations",
        "Aliyun.OSS.Bucket in cn-hongkong does not send PutBucketEncryption PUT /?encryption",
      ],
    ],
    [
      "an invocation that is always synchronous",
      [
        {
          path: INVOKE,
          from: '"x-fc-invocation-type": invocationType,',
          to: '"x-fc-invocation-type": invocationType && "Sync",',
        },
      ],
      [
        /Aliyun\.FC\.InvokeFunction for later in cn-hongkong sends the headers .*documented as .*"Async"/,
      ],
    ],
    [
      "another version of Message Service",
      [{ path: MNS, from: '"x-mns-version": "2015-06-06"', to: '"x-mns-version": "2014-07-08"' }],
      ["SendMessage uses API version 2014-07-08, documented as mns 2015-06-06"],
    ],
    [
      "another version of Log Service",
      [{ path: SLS, from: '"x-log-apiversion": "0.6.0"', to: '"x-log-apiversion": "0.5.0"' }],
      ["PutLogs uses API version 0.5.0, documented as sls 0.6.0"],
    ],
    [
      "an MNS signature that leaves the query out",
      [{ path: MNS, from: 'r.path + (query ? "?" + query : "")', to: "r.path" }],
      [
        "Aliyun.MNS.DeleteMessage in cn-hongkong is not signed as documented: SignatureDoesNotMatch",
      ],
    ],
    [
      "an SLS signature of the query in percent encoding",
      [
        {
          path: SLS,
          from: 'r.path + (signed ? "?" + signed : "")',
          to: 'r.path + (signed && "?" + encodeURIComponent(signed))',
        },
      ],
      [
        "Aliyun.SLS.Project with every property in cn-hongkong is not signed as documented: SignatureDoesNotMatch",
      ],
    ],
    [
      "logs that come with their size after packing",
      [
        {
          path: SLS,
          from: "String(r.rawSize ?? body?.length ?? 0)",
          to: "String(body?.length ?? 0)",
        },
      ],
      ["Aliyun.SLS.PutLogs in cn-hongkong is not signed as documented: PostBodyUncompressError"],
    ],
    [
      "logs that nobody can unpack",
      [
        {
          path: "src/SLS/PutLogsHttp.ts",
          from: '                "x-log-compresstype": "lz4",\n',
          to: "",
        },
      ],
      ["Aliyun.SLS.PutLogs in cn-hongkong is not signed as documented: InvalidBodyRawSize"],
    ],
    [
      "logs without their source",
      [
        {
          path: "src/SLS/logGroup.ts",
          from: "field(4, source)",
          to: "field(5, source)",
        },
      ],
      [/Aliyun\.SLS\.PutLogs in cn-hongkong sends the body \d+ bytes /],
    ],
    [
      "a queue of a VPC on the public host",
      [
        {
          path: "src/MNS/SendMessageHttp.ts",
          from: "            internal,\n",
          to: "            internal: internal && false,\n",
        },
      ],
      [
        /Aliyun\.MNS\.SendMessage from a VPC in cn-hongkong sends SendMessage POST \d+\.mns\.cn-hongkong\.aliyuncs\.com\S*, documented as SendMessage POST \d+\.mns\.cn-hongkong-internal\./,
      ],
    ],
    [
      "a batch that receives one message",
      [
        {
          path: "src/MNS/ReceiveMessageHttp.ts",
          from: "numOfMessages: batch ? maxMessages : undefined",
          to: "numOfMessages: batch ? 1 : undefined",
        },
      ],
      [
        /Aliyun\.MNS\.ReceiveMessage of several from a VPC in cn-hongkong sends .*numOfMessages=1&waitseconds=10, documented as .*numOfMessages=16&/,
      ],
    ],
    [
      "a project that is made on its own host",
      [
        {
          path: "src/SLS/Project.ts",
          from: 'c.sls("CreateProject", "POST", "/", z.unknown(), {',
          to: 'c.sls("CreateProject", "POST", "/", z.unknown(), {\n              project: projectName,',
        },
      ],
      [
        /Aliyun\.SLS\.Project in cn-hongkong does not send CreateProject POST cn-hongkong\.log\.aliyuncs\.com\//,
      ],
    ],
    [
      "a secret that is always deleted for good",
      [
        {
          path: "src/KMS/Secret.ts",
          from: "olds?.forceDeleteWithoutRecovery === true;",
          to: "olds?.forceDeleteWithoutRecovery !== null;",
        },
      ],
      [
        /Aliyun\.KMS\.Secret in cn-hongkong sends DeleteSecret .*ForceDeleteWithoutRecovery=true\S*, which is none of its operations/,
        /Aliyun\.KMS\.Secret in cn-hongkong does not send DeleteSecret .*RecoveryWindowInDays=30/,
      ],
    ],
    [
      "a project whose logs are always deleted",
      [
        {
          path: "src/SLS/Project.ts",
          from: "olds?.forceDelete === true",
          to: "olds !== undefined",
        },
      ],
      [
        /Aliyun\.SLS\.Project in cn-hongkong sends DeleteProject DELETE \S+\?forceDelete=true, which is none of its operations/,
      ],
    ],
    [
      "a gateway that is always deleted by force",
      [
        {
          path: "src/VPC/NatGateway.ts",
          from: "Force: force ? true : undefined,",
          to: "Force: true,",
        },
      ],
      [
        /Aliyun\.VPC\.NatGateway in cn-hongkong sends DeleteNatGateway .*Force=true\S*, which is none of its operations/,
      ],
    ],
    [
      "a cache that is resized by force without being told to",
      [
        {
          path: "src/KVStore/Instance.ts",
          from: "ForceUpgrade: news.forceUpgrade === true,",
          to: "ForceUpgrade: news.forceUpgrade !== false,",
        },
      ],
      [
        /Aliyun\.KVStore\.Instance in cn-hongkong sends ModifyInstanceSpec .*ForceUpgrade=true\S*, which is none of its operations/,
      ],
    ],
    [
      "a cache with a public network",
      [
        {
          path: "src/KVStore/Instance.ts",
          from: 'NetworkType: "VPC",',
          to: 'NetworkType: "CLASSIC",',
        },
      ],
      [/InvalidNetworkType\.Format/],
    ],
    [
      "a domain that goes with its records without being told to",
      [
        {
          path: "src/DNS/Domain.ts",
          from: "if (olds.forceDestroy !== true) {",
          to: "if (olds.forceDestroy === false) {",
        },
      ],
      [/Aliyun\.DNS\.Domain in cn-hongkong does not send DescribeDomainRecords /],
    ],
    [
      "an event source whose role may do everything",
      [
        {
          path: "src/OSS/BucketEventSource.ts",
          from: 'Action: ["fc:InvokeFunction"]',
          to: 'Action: ["fc:*"]',
        },
      ],
      [/Aliyun\.OSS\.BucketEventSource in cn-hongkong does not send CreatePolicy /],
    ],
    [
      "an event source whose role another service may take on",
      [
        {
          path: "src/OSS/BucketEventSource.ts",
          from: 'service: "oss.aliyuncs.com",',
          to: 'service: "mns.aliyuncs.com",',
        },
      ],
      [/Aliyun\.OSS\.BucketEventSource in cn-hongkong does not send CreateRole /],
    ],
    [
      "a parameter that nobody documented",
      [
        {
          path: "src/VPC/SnatEntry.ts",
          from: "SnatEntryName: name,",
          to: "EntryName: name,",
        },
      ],
      ["CreateSnatEntry sends EntryName, which is not documented"],
    ],
    [
      "a request without a parameter that it needs",
      [
        {
          path: "src/VPC/SnatEntry.ts",
          from: "{ ...deletion(c, instanceId), SnatTableId: snatTableId, SnatEntryId: snatEntryId }",
          to: "{ ...deletion(c, instanceId), SnatEntryId: snatEntryId }",
        },
      ],
      ["DeleteSnatEntry does not send SnatTableId"],
    ],
    [
      "the central host for a cache of another region",
      [
        {
          path: "src/Region.ts",
          from: "/^cn-hangzhou(?:-finance)?$/.test(r)",
          to: "/^cn-/.test(r)",
        },
      ],
      [
        "src/Region.ts: kvstore is r-kvstore.aliyuncs.com, documented as r-kvstore.cn-hongkong.aliyuncs.com",
      ],
    ],
    [
      "a certificate without its key",
      [
        {
          path: "src/CAS/Certificate.ts",
          from: "Key: Redacted.value(privateKey)",
          to: "Key: String(privateKey)",
        },
      ],
      [/Aliyun\.CAS\.Certificate in cn-hongkong does not send UploadUserCertificate /],
    ],
    [
      "a secret under another prefix than the one asked for",
      [
        {
          path: "src/SecretsProvider.ts",
          from: "secretName.startsWith(prefix) ?",
          to: "secretName !== prefix ?",
        },
      ],
      [/Aliyun\.Secrets in cn-hongkong sends GetSecretValue .*, which is none of its operations/],
    ],
    [
      "an operation whose name is computed",
      [{ path: "src/VPC/index.ts", from: '"DeleteVpc"', to: '"Delete" + "Vpc"' }],
      [/src\/VPC\/index\.ts:\d+ sends an operation this audit cannot read/],
    ],
    [
      "a client method that is called under another name",
      [
        {
          path: "src/RAM/Group.ts",
          from: "export const groupProvider",
          to: 'export const listGroups = ({ rpc: send }: Client) =>\n  send("ram", "ListGroups", {}, z.unknown());\nexport const groupProvider',
        },
      ],
      [/src\/RAM\/Group\.ts:\d+ takes `rpc` off the client, which hides what it sends/],
    ],
    [
      "an operation that is not documented",
      [{ path: "src/VPC/index.ts", from: '"DescribeVpcs"', to: '"ListVpcs"' }],
      [
        "ListVpcs is not a documented operation in scripts/lib/official.mjs",
        /src\/VPC\/index\.ts:\d+ sends ListVpcs, which scripts\/lib\/official\.mjs has not for vpc/,
      ],
    ],
  ],
};

const names: readonly Audit[] = ["audit-services", "audit-protocol"];
describe.concurrent.each(names)("%s", (name) => {
  it("passes on an unchanged copy", { timeout: 120_000 }, async ({ expect }) => {
    const { code, output } = await audit(name, []);
    expect(output).toMatch(new RegExp(`^${name}: \\d+ `));
    expect(code).toBe(0);
  });
  for (const [mistake, changes, problems] of mutations[name])
    it("refuses " + mistake, { timeout: 120_000 }, async ({ expect }) => {
      const { code, output } = await audit(name, changes);
      for (const problem of problems) expect.soft(output).toMatch(problem);
      expect(code).toBe(1);
    });
});
