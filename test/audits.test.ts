import { beforeAll, describe, expect, it } from "vitest";
import * as protocol from "../scripts/audit-protocol.mjs";
import * as services from "../scripts/audit-services.mjs";

type Services = Parameters<typeof services.auditServices>[0];
type Protocol = Parameters<typeof protocol.auditProtocol>[0];
/** Change one file. The text must be there, or the test would prove nothing. */
const change = (files: Record<string, string>, path: string, from: string | RegExp, to: string) => {
  const text = files[path] ?? "";
  if (text.replace(from, to) === text) throw Error(`${path} has no ${String(from)}`);
  return { ...files, [path]: text.replace(from, to) };
};

describe("audit:services", () => {
  let repository: Services;
  beforeAll(async () => {
    repository = await services.collect();
  });
  const audit = (altered: Partial<Services>) =>
    services.auditServices({ ...repository, ...altered }).problems;
  const without = (list: string[], name: string) => list.filter((entry) => entry !== name);

  it("accepts the repository", () => {
    expect(audit({})).toEqual([]);
  });
  it("wants every resource and binding registered, and nothing else", () => {
    const { registered } = repository;
    expect(audit({ registered: without(registered, "Aliyun.RAM.Role") })).toEqual([
      "src/Providers.ts does not register Aliyun.RAM.Role",
    ]);
    expect(audit({ registered: without(registered, "Aliyun.OSS.GetObject") })).toEqual([
      "src/Providers.ts does not register Aliyun.OSS.GetObject",
    ]);
    expect(audit({ registered: [...registered, "Aliyun.MNS.Queue"] })).toEqual([
      "src/Providers.ts registers Aliyun.MNS.Queue, which no service declares",
    ]);
  });
  it("wants every resource and binding layer exported from the service and the root", () => {
    const { OSS } = repository.exported;
    expect(
      audit({
        exported: {
          ...repository.exported,
          OSS: {
            root: without(OSS.root, "Bucket"),
            subpath: without(OSS.subpath, "PutObjectHttp"),
          },
        },
      }),
    ).toEqual([
      "src/index.ts does not export OSS.Bucket",
      "src/OSS/index.ts does not export PutObjectHttp",
    ]);
    const { "./RAM": _, ...exports } = repository.exports;
    expect(audit({ exports })).toEqual(['package.json#exports has no "./RAM"']);
  });
  it("wants a working provider for every resource", () => {
    const { files } = repository;
    const provider = /export const aliasProvider = provider\(Alias,/;
    expect(audit({ files: change(files, "src/FC/Alias.ts", provider, "const none = (") })).toEqual([
      "src/FC/Alias.ts: Alias has no provider",
    ]);
    expect(
      audit({ files: change(files, "src/FC/Alias.ts", "  delete: (", "  remove: (") }),
    ).toEqual(["src/FC/Alias.ts: the provider of Alias has no delete"]);
    expect(
      audit({
        files: change(files, "src/FC/Alias.ts", '"Invalid FC alias name"', '"Not implemented"'),
      }),
    ).toEqual(["src/FC/Alias.ts: the provider of Alias is a placeholder"]);
  });
  it("wants an implementation and tests for every binding", () => {
    const { files } = repository;
    const { "src/OSS/HeadObjectHttp.ts": _, ...rest } = files;
    expect(audit({ files: rest })).toEqual([
      "src/OSS/HeadObjectHttp.ts does not define HeadObjectHttp as a layer of HeadObject",
    ]);
    const path = "test/oss.bindings.test.ts";
    const untested = 'test/ has no describe("HeadObject") block with tests';
    expect(
      audit({ files: change(files, path, 'describe("HeadObject"', 'describe("Head"') }),
    ).toEqual([untested]);
    expect(
      audit({ files: change(files, path, 'describe("HeadObject"', '// describe("HeadObject"') }),
    ).toEqual([untested]);
    expect(
      audit({
        files: change(
          files,
          path,
          'describe("HeadObject"',
          'describe("HeadObject", () => {});\ndescribe("Head"',
        ),
      }),
    ).toEqual([untested]);
  });
  it.each([
    ['Resource: ["*"]', 'Resource "*"'],
    ['Resource: "*"', 'Resource "*"'],
    ['Resource: [arnOf(fn), "*"]', 'Resource "*"'],
    ['Resource: ["acs:fc:*:*:*"]', 'Resource "acs:fc:*:*:*"'],
    ['Resource: [ossArn("*")]', "every bucket"],
  ])("refuses a grant of %s", (grant, found) => {
    const path = "src/FC/InvokeFunctionHttp.ts";
    const files = change(repository.files, path, "Resource: [arnOf(fn)]", grant);
    expect(audit({ files })).toEqual([
      expect.stringMatching(/^src\/FC\/InvokeFunctionHttp\.ts:\d+ grants too much: /),
    ]);
    expect(audit({ files })[0]).toContain(found);
  });
  it("refuses a wildcard action, and allows a service without resources when it says why", () => {
    const path = "src/FC/InvokeFunctionHttp.ts";
    const wide = change(repository.files, path, '["fc:InvokeFunction"]', '["fc:*"]');
    expect(audit({ files: wide })[0]).toContain('Action "fc:*"');
    const line = '{ Effect: "Allow", Action: ["fc:InvokeFunction"], Resource: [arnOf(fn)] },';
    const scoped = '{ Effect: "Allow", Action: ["fc:ListFunctions"], Resource: ["*"] },';
    expect(
      audit({
        files: change(
          repository.files,
          path,
          line,
          "// audit:service-scoped ListFunctions has no resource\n" + scoped,
        ),
      }),
    ).toEqual([]);
    expect(
      audit({
        files: change(repository.files, path, line, "// audit:service-scoped\n" + scoped),
      }),
    ).toHaveLength(1);
  });
  it("finds a new service directory that is not wired up", () => {
    const files = {
      ...repository.files,
      "src/MNS/index.ts": 'export const Queue = Resource<Queue>("Aliyun.MNS.Queue");\n',
    };
    expect(audit({ files })).toEqual([
      'package.json#exports has no "./MNS"',
      "src/MNS/index.ts does not export Queue",
      "src/index.ts does not export MNS.Queue",
      "src/Providers.ts does not register Aliyun.MNS.Queue",
      "src/MNS/index.ts: Queue has no provider",
    ]);
    expect(audit({ files: { ...files, "src/MNS/index.ts": "export const a = 1;" } })).toEqual([
      "src/MNS declares no resource or binding",
    ]);
    expect(
      audit({ files: { ...files, "src/MNS/index.ts": "const Queue = Resource(type);" } }),
    ).toContain("src/MNS/index.ts declares a resource or binding in a form this audit cannot read");
  });
});

describe("audit:protocol", () => {
  let repository: Protocol;
  beforeAll(async () => {
    repository = await protocol.collect();
  });
  const audit = (altered: Partial<Protocol>) =>
    protocol.auditProtocol({ ...repository, ...altered }).problems;

  it("accepts the repository", () => {
    expect(audit({})).toEqual([]);
  });
  it.each([
    ['from "./Errors.ts"', /without the \.js extension/],
    ['from "./Errors"', /without the \.js extension/],
    ['from "./Missing.js"', /does not exist/],
  ])("refuses an import %s", (specifier, message) => {
    const files = change(repository.files, "src/Arn.ts", 'from "./Errors.js"', specifier);
    expect(audit({ files })).toEqual([expect.stringMatching(message)]);
  });
  it("wants the documented host and API version, with a comment", () => {
    const { endpointHost, files } = repository;
    expect(
      audit({ endpointHost: { ...endpointHost, ram: (r) => `ram.${r}.aliyuncs.com` } }),
    ).toEqual([
      "src/Region.ts: ram is ram.cn-hongkong.aliyuncs.com, documented as ram.aliyuncs.com",
    ]);
    expect(audit({ endpointHost: { ...endpointHost, mns: () => "mns.aliyuncs.com" } })).toEqual([
      "src/Region.ts: the mns host has no doc comment",
      "mns (mns.aliyuncs.com) is not in the documented hosts of this audit",
    ]);
    const { sts: _, ...rest } = endpointHost;
    expect(audit({ endpointHost: rest })).toEqual(["src/Region.ts has no host for sts"]);
    expect(
      audit({ files: change(files, "src/Protocol/client.ts", 'ram: "2015-05-01"', 'ram: "2014"') }),
    ).toEqual([expect.stringContaining("ram uses API version 2014")]);
    expect(
      audit({ files: change(files, "src/Region.ts", /\/\*\* Resource Access.*\*\//, "") }),
    ).toEqual(["src/Region.ts: the ram host has no doc comment"]);
  });
  it("refuses any in a declaration, but not in its comments", () => {
    const declarations = {
      "dist/A.d.ts": "/** any value */\nexport declare const a: any;\n",
      "dist/B.d.ts": "// any\nexport declare const company: string;\n",
    };
    expect(audit({ declarations })).toEqual(["dist/A.d.ts:2 has `any` in an exported signature"]);
  });
  it("wants built code and types for every subpath, and no SDK", () => {
    const { manifest } = repository;
    expect(audit({ exists: (path) => !path.endsWith("RAM/index.d.ts") })).toEqual([
      'package.json#exports["./RAM"] has no built types: ./dist/RAM/index.d.ts',
    ]);
    expect(
      audit({
        manifest: { ...manifest, exports: { ...manifest.exports, "./MNS": "./dist/MNS.js" } },
      }),
    ).toHaveLength(2);
    expect(
      audit({ manifest: { ...manifest, dependencies: { "@alicloud/fc20230330": "^4.0.0" } } }),
    ).toEqual(["package.json depends on @alicloud/fc20230330 at runtime"]);
  });
});
