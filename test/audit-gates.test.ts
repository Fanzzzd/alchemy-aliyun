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
          from: '"https://" + host)',
          to: '"https://" + host.replace("ram", "ims"))',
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
