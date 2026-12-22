import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import * as protocol from "../scripts/audit-protocol.mjs";
import * as services from "../scripts/audit-services.mjs";
import { activeTests } from "../scripts/lib/syntax.mjs";

const DELETE_BODY =
  "<Delete><Quiet>false</Quiet><Object><Key>one</Key></Object><Object><Key>two</Key></Object></Delete>";
type Case = import("../scripts/lib/bindings.mjs").Case;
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
  }, 60_000);
  const audit = (altered: Partial<Services>) =>
    services.auditServices({ ...repository, ...altered }).problems;
  const without = (list: string[], name: string) => list.filter((entry) => entry !== name);
  const omit = <T>(record: Record<string, T>, name: string) =>
    Object.fromEntries(Object.entries(record).filter(([key]) => key !== name));
  /** The same change to a statement in every evaluation of one binding. */
  const evaluatedAs = (id: string, change: object) => {
    const cases = repository.evaluated[id];
    if (typeof cases === "string") throw Error(cases);
    return {
      ...repository.evaluated,
      [id]: cases.map((c) => ({
        ...c,
        statements: c.statements.map((s) => ({ ...s, ...change })),
      })),
    };
  };

  it("accepts the repository", () => {
    expect(audit({})).toEqual([]);
  });
  it("wants every resource and binding registered, and nothing else", () => {
    const { registered } = repository;
    expect(audit({ registered: omit(registered, "Aliyun.RAM.Role") })).toEqual([
      "src/Providers.ts does not register Aliyun.RAM.Role",
    ]);
    expect(audit({ registered: omit(registered, "Aliyun.OSS.GetObject") })).toEqual([
      "src/Providers.ts does not register Aliyun.OSS.GetObject",
    ]);
    expect(audit({ registered: { ...registered, "Aliyun.NAS.FileSystem": [] } })).toEqual([
      "src/Providers.ts registers Aliyun.NAS.FileSystem, which no service declares",
    ]);
  });
  it("wants every resource and binding layer exported from the service and the root", () => {
    const { OSS } = repository.exported;
    expect(
      audit({
        exported: {
          ...repository.exported,
          OSS: {
            ...OSS,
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
    const { files, registered } = repository;
    const steps = without(registered["Aliyun.FC.Alias"], "delete");
    expect(audit({ registered: { ...registered, "Aliyun.FC.Alias": steps } })).toEqual([
      "The provider of Aliyun.FC.Alias has no delete",
    ]);
    expect(
      audit({
        files: change(files, "src/FC/Alias.ts", '"Invalid FC alias name"', '"Not implemented"'),
      }),
    ).toEqual([expect.stringMatching(/^src\/FC\/Alias\.ts:\d+ is a placeholder$/)]);
  });
  it("wants an implementation of every binding that can be run", () => {
    const { files, evaluated } = repository;
    const id = "Aliyun.OSS.HeadObject";
    expect(audit({ files: omit(files, "src/OSS/HeadObjectHttp.ts") })).toContain(
      "src/OSS/HeadObject.ts: src/OSS/HeadObjectHttp.ts is missing",
    );
    expect(audit({ evaluated: omit(evaluated, id) })).toEqual([
      id + " could not be run: it has no implementation",
    ]);
    expect(audit({ evaluated: { ...evaluated, [id]: "Error: no" } })).toEqual([
      id + " could not be run: Error: no",
    ]);
  });
  it("wants tests that run and check something for every binding and resource", () => {
    const { files } = repository;
    const path = "test/oss.bindings.test.ts";
    const untested =
      'test/ has no describe("HeadObject") block with an active test that uses OSS.HeadObject';
    expect(
      audit({ files: change(files, path, 'describe("HeadObject"', 'describe.skip("HeadObject"') }),
    ).toEqual([untested]);
    expect(
      audit({ files: change(files, path, 'describe("HeadObject"', 'describe("Head"') }),
    ).toEqual([untested]);
    // The describe block of the binding is there, but its tests are elsewhere.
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
    ['it("a", () => { expect(OSS.Bucket); });', 1],
    ['it.each([1])("a", () => { expect(OSS.Bucket); });', 1],
    ['it("a", inCloud(async () => check()));\nconst check = () => expect(OSS.Bucket);', 1],
    ['it("a", () => { OSS.Bucket; });', 0],
    ['// it("a", () => { expect(OSS.Bucket); });', 0],
    ['it.skip("a", () => { expect(OSS.Bucket); });', 0],
    ['it.todo("a");\nexpect(OSS.Bucket);', 0],
    ['it.skipIf(true)("a", () => { expect(OSS.Bucket); });', 0],
    ['it.skip.each([1])("a", () => { expect(OSS.Bucket); });', 0],
    ['describe.skip("b", () => { it("a", () => { expect(OSS.Bucket); }); });', 0],
    ["const example = 'it(\"a\", () => { expect(OSS.Bucket); })';", 0],
  ])("counts the tests that run in %s", (text, count) => {
    const tests = activeTests(text).filter(({ paths }) => paths.has("OSS.Bucket"));
    expect(tests).toHaveLength(count);
  });
  it.each([
    'Resource: ["*"]',
    'Resource: "*"',
    'Resource: [arnOf(fn), "*"]',
    'Resource: ["acs:fc:*:*:*"]',
    "Resource: everything",
  ])("refuses a grant with %s", (grant) => {
    const path = "src/FC/InvokeFunctionHttp.ts";
    const files = change(repository.files, path, "Resource: [arnOf(fn)]", grant);
    expect(audit({ files })).toEqual([
      expect.stringMatching(/^src\/FC\/InvokeFunctionHttp\.ts:\d+ grants too much or hides it: /),
    ]);
  });
  it.each([
    [{ Resource: ["*"] }, /asks for fc:InvokeFunction on "\*"/],
    [{ Resource: ["acs:fc:*:*:functions/*"] }, /asks for fc:InvokeFunction on /],
    [{ Resource: ["acs:fc:*:*:functions/audit-target-two"] }, /asks for fc:InvokeFunction on /],
    [{ Resource: [] }, /names no resource/],
    [{ Resource: undefined, NotResource: ["a"] }, /asks for something else than an action/],
    [{ Action: ["fc:*"] }, /asks for the action "fc:\*"/],
    [{ Action: ["*"] }, /asks for the action "\*"/],
    [{ Action: ["fc:DeleteFunction"] }, /asks for fc:DeleteFunction, which .* does not say/],
    [{ Action: [] }, /asks for something else than an action/],
    [{ Effect: "Deny" }, /asks for something else than an action/],
  ])("refuses a binding that asks for %j", (statement, problem) => {
    const evaluated = evaluatedAs("Aliyun.FC.InvokeFunction", statement);
    expect(audit({ evaluated })).toContainEqual(expect.stringMatching(problem));
  });
  it("calls every binding with only its targets, and with every value of its options", () => {
    const callsOf = (id: string) => {
      const cases = repository.evaluated[id];
      if (typeof cases === "string") throw Error(cases);
      return cases.map((call) => omit<unknown>({ ...call }, "statements"));
    };
    const [omitted, none] = [1, 2].map((targets) => [
      { count: targets, omitted: true },
      { count: targets + 1 },
    ]);
    const versioned = (count: number) => [
      { count, options: {} },
      { count, options: { versioned: undefined } },
      { count, options: { versioned: false } },
      { count, options: { versioned: true } },
      { count, options: { versioned: "false" } },
    ];
    expect(callsOf("Aliyun.OSS.DeleteObject")).toStrictEqual([...versioned(2), ...omitted]);
    expect(callsOf("Aliyun.OSS.CopyObject")).toStrictEqual([...versioned(3), ...none]);
    expect(callsOf("Aliyun.OSS.PutObject")).toStrictEqual([{ count: 2, options: {} }, ...omitted]);
    const both = callsOf("Aliyun.OSS.GetObject");
    expect(both).toHaveLength(5 * 5 + 2);
    expect(both).toContainEqual({
      count: 2,
      options: { versioned: false, includeListObjects: true },
    });
  });
  it("refuses an option that does something without being true", () => {
    const { evaluated } = repository;
    const id = "Aliyun.OSS.DeleteObject";
    const cases = evaluated[id];
    if (typeof cases === "string") throw Error(cases);
    const on = cases.find((c) => c.options?.versioned === true)?.statements ?? [];
    const problem = `${id} does not treat an option like a missing one when it is not true,`;
    const auditWith = (changed: (call: Case) => unknown) =>
      audit({
        evaluated: {
          ...evaluated,
          [id]: cases.map((c) => (changed(c) ? { ...c, statements: on } : c)),
        },
      });
    expect(auditWith((c) => c.options?.versioned === false)).toEqual([
      problem + " with versioned: false",
    ]);
    expect(auditWith((c) => c.omitted)).toEqual([problem + " without options"]);
    expect(auditWith((c) => !c.omitted && !c.options)).toEqual([
      problem + " with undefined as its options",
    ]);
  });
  it("refuses a grant in the source that no option asks for", () => {
    const { evaluated } = repository;
    const id = "Aliyun.OSS.GetObject";
    const cases = evaluated[id];
    if (typeof cases === "string") throw Error(cases);
    const unused = cases.filter((c) => c.options?.versioned !== true);
    expect(audit({ evaluated: { ...evaluated, [id]: unused } })).toEqual([
      "src/OSS/GetObjectHttp.ts grants oss:GetObjectVersion, which Aliyun.OSS.GetObject never asks for",
    ]);
  });
  it.each([
    ['["fc:*"]', 'grants too much: Action "fc:*"'],
    ['["*"]', 'grants too much: Action "*"'],
    ["[wide]", "has a grant that is not written out: Action [wide]"],
    ["wide", "has a grant that is not written out: Action wide"],
    ["[...wide]", "has a grant that is not written out: Action [...wide]"],
    ['["fc:" + name]', 'has a grant that is not written out: Action ["fc:" + name]'],
    ["[`fc:${name}`]", "has a grant that is not written out: Action [`fc:${name}`]"],
  ])("refuses the action %s", (action, problem) => {
    const path = "src/FC/InvokeFunctionHttp.ts";
    const files = change(repository.files, path, '["fc:InvokeFunction"]', action);
    expect(audit({ files })).toContainEqual(expect.stringContaining(problem));
  });
  it("allows a service without resources when it says why", () => {
    const path = "src/FC/InvokeFunctionHttp.ts";
    const evaluated = evaluatedAs("Aliyun.FC.InvokeFunction", {
      Action: ["fc:ListFunctions"],
      Resource: ["*"],
    });
    const line = '{ Effect: "Allow", Action: ["fc:InvokeFunction"], Resource: [arnOf(fn)] },';
    const scoped = '{ Effect: "Allow", Action: ["fc:ListFunctions"], Resource: ["*"] },';
    expect(
      audit({
        evaluated,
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
        evaluated,
        files: change(repository.files, path, line, "// audit:service-scoped\n" + scoped),
      }),
    ).toHaveLength(2);
  });
  it("wants a binding to ask for what its requests need, and for no more", () => {
    const { files } = repository;
    const id = "Aliyun.KMS.Decrypt";
    const path = "src/KMS/DecryptHttp.ts";
    // Both are named actions on the one key, written out in the source.
    expect(
      audit({
        files: change(files, path, '["kms:Decrypt"]', '["kms:Decrypt", "kms:Encrypt"]'),
        evaluated: evaluatedAs(id, { Action: ["kms:Decrypt", "kms:Encrypt"] }),
      }),
    ).toEqual([id + " asks for kms:Encrypt, which its requests do not need"]);
    expect(
      audit({
        files: change(files, path, '["kms:Decrypt"]', '["kms:Encrypt"]'),
        evaluated: evaluatedAs(id, { Action: ["kms:Encrypt"] }),
      }),
    ).toEqual([
      id + " asks for kms:Encrypt, which its requests do not need",
      id + " does not ask for kms:Decrypt, which its requests need",
    ]);
  });
  it.each([
    ["Aliyun.KMS.GetSecretValue", "acs:kms:*:*:secret/*"],
    ["Aliyun.KMS.Encrypt", "acs:kms:*:*:alias/audit-target"],
    ["Aliyun.MNS.SendMessage", "acs:mns:*:*:/queues/audit-target"],
    ["Aliyun.MNS.PublishMessage", "acs:mns:*:*:/queues/audit-target/messages"],
    ["Aliyun.SLS.PutLogs", "acs:log:*:*:project/audit-target"],
    ["Aliyun.SLS.GetLogs", "acs:log:*:*:project/audit-target/logstore/*"],
    ["Aliyun.CR.GetAuthorizationToken", "acs:cr:*:*:repository/audit-target"],
    ["Aliyun.CR.GetAuthorizationToken", "acs:kms:*:*:instance/audit-target"],
  ])("refuses %s on %s, on which RAM does not check it", (id, resource) => {
    const problems = audit({ evaluated: evaluatedAs(id, { Resource: [resource] }) });
    expect(problems.length).toBeGreaterThan(0);
    for (const problem of problems) expect(problem).toContain(`${id} asks for `);
  });
  it("tries a target with its resource name, and a secret with a key of its own", () => {
    const formsOf = (id: string) => {
      const cases = repository.evaluated[id];
      if (typeof cases === "string") throw Error(cases);
      return new Set(cases.map((c) => c.form?.when));
    };
    const placed = "for a target with its resource name";
    for (const id of ["FC.InvokeFunction", "MNS.SendMessage", "SLS.GetLogs", "KMS.Decrypt"])
      expect([...formsOf("Aliyun." + id)]).toEqual([undefined, placed]);
    expect([...formsOf("Aliyun.KMS.PutSecretValue")]).toEqual([
      undefined,
      placed,
      "for a secret with a key of its own",
      "for a secret with its resource name and a key of its own",
    ]);
    // The name of a bucket says all there is.
    expect([...formsOf("Aliyun.OSS.GetObject")]).toEqual([undefined]);
  });
  describe.each([
    ["Aliyun.FC.InvokeFunction", "functions/audit-target"],
    ["Aliyun.KMS.Decrypt", "key/audit-target"],
    ["Aliyun.MNS.ReceiveMessage", "/queues/audit-target/messages"],
    ["Aliyun.SLS.PutLogs", "project/audit-project/logstore/audit-target"],
    ["Aliyun.CR.GetAuthorizationToken", "instance/audit-target"],
  ])("the region and the account of %s", (id, name) => {
    const [named, unnamed] = [" for a target with its resource name", ""];
    // A target that does not say where it is gets a grant that works wherever that is.
    it.each([
      ["audit-region:1234567890", named, true],
      ["*:*", named, false],
      ["*:1234567890", named, false],
      ["audit-region:*", named, false],
      ["cn-hongkong:1234567890", named, false],
      ["*:*", unnamed, true],
      ["cn-hongkong:*", unnamed, false],
      ["audit-region:1234567890", unnamed, false],
    ])("are compared with %s%s", (place, when, fits) => {
      const cases = repository.evaluated[id];
      if (typeof cases === "string") throw Error(cases);
      const { Action, Resource } = cases[0].statements[0];
      const resource = `acs:${String(Resource).split(":")[1]}:${place}:${name}`;
      const changed = cases.map((c) =>
        Boolean(c.form?.placed) === (when === named)
          ? { ...c, statements: c.statements.map((s) => ({ ...s, Resource: [resource] })) }
          : c,
      );
      expect(audit({ evaluated: { ...repository.evaluated, [id]: changed } })).toEqual(
        fits ? [] : [`${id} asks for ${String(Action)} on "${resource}"${when}`],
      );
    });
  });
  it("finds a new service directory that is not wired up", () => {
    const files = {
      ...repository.files,
      "src/NAS/index.ts":
        'export const FileSystem = Resource<FileSystem>("Aliyun.NAS.FileSystem");\n',
    };
    expect(audit({ files })).toEqual([
      'package.json#exports has no "./NAS"',
      "src/NAS/index.ts does not export FileSystem",
      "src/index.ts does not export NAS.FileSystem",
      "src/Providers.ts does not register Aliyun.NAS.FileSystem",
      "test/ has no active test with an expect that uses NAS.FileSystem",
    ]);
    expect(audit({ files: { ...files, "src/NAS/index.ts": "export const a = 1;" } })).toEqual([
      "src/NAS declares no resource or binding",
    ]);
    expect(
      audit({ files: { ...files, "src/NAS/index.ts": "const FileSystem = Resource(type);" } }),
    ).toContain(
      "src/NAS/index.ts:1 declares a resource or binding in a form this audit cannot read",
    );
  });
});

describe("audit:protocol", () => {
  let repository: Protocol;
  beforeAll(async () => {
    repository = await protocol.collect();
  }, 60_000);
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
  it("wants the documented host, with a comment", () => {
    const { endpointHost, files } = repository;
    expect(
      audit({ endpointHost: { ...endpointHost, ram: (r) => `ram.${r}.aliyuncs.com` } }),
    ).toEqual([
      "src/Region.ts: ram is ram.cn-hongkong.aliyuncs.com, documented as ram.aliyuncs.com",
    ]);
    expect(audit({ endpointHost: { ...endpointHost, nas: () => "nas.aliyuncs.com" } })).toEqual([
      "src/Region.ts: the nas host has no doc comment",
      "nas (nas.aliyuncs.com) is not in scripts/lib/official.mjs",
    ]);
    expect(
      audit({ files: change(files, "src/Region.ts", /\/\*\* Resource Access.*\*\//, "") }),
    ).toEqual(["src/Region.ts: the ram host has no doc comment"]);
  });
  type Request = Protocol["captured"]["requests"][number];
  /** Change the requests that `from` sent in one region, after they were signed. */
  const resend = (from: string, alter: (request: Request) => Partial<Request>) => {
    const { requests, problems } = repository.captured;
    const own = (r: Request) => r.from === from && r.region === "cn-hongkong";
    if (!requests.some(own)) throw Error("No request from " + from);
    return {
      problems,
      requests: requests.map((r) => (own(r) ? { ...r, ...alter(r) } : r)),
    };
  };
  const signature = (error: string) => `is not signed as documented: ${error}`;
  describe("when it looks at the requests later", () => {
    afterEach(() => void vi.useRealTimers());
    it.each([
      ["an hour", 3_600_000],
      ["a month", 30 * 86_400_000],
    ])("still accepts them after %s", (_, later) => {
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + later });
      expect(audit({})).toEqual([]);
    });
    /** Move the time at which the requests of a scenario arrived. */
    const arriving = (from: string, late: (request: Request) => number) =>
      audit({ captured: resend(from, (r) => ({ at: (r.at ?? 0) + late(r) })) });
    const expiresIn = ({ search }: Request) =>
      Number(new URLSearchParams(search).get("x-oss-expires")) * 1000;
    it.each([
      "Aliyun.OSS.PresignGetObject",
      "Aliyun.OSS.PresignGetObject of a version",
      "Aliyun.OSS.PresignPutObject",
    ])("refuses a URL of %s that arrived after its last second", (from) => {
      // The signature has no milliseconds, so the URL is up to a second older than it says.
      expect(arriving(from, (r) => expiresIn(r) - 1000)).toEqual([]);
      const problems = arriving(from, (r) => expiresIn(r) + 1000);
      expect(problems).toEqual([`${from} in cn-hongkong ${signature("RequestExpired")}`]);
    });
    it.each([
      ["ram GetRole", "InvalidTimeStamp.Expired"],
      ["Aliyun.KMS.Decrypt", "InvalidTimeStamp.Expired"],
      ["Aliyun.MNS.SendMessage", "RequestTimeTooSkewed"],
      ["Aliyun.SLS.PutLogs", "RequestTimeTooSkewed"],
      ["Aliyun.OSS.GetObject", "RequestTimeTooSkewed"],
    ])("refuses %s when it arrived a quarter of an hour late or early", (from, error) => {
      const problem = `${from} in cn-hongkong ${signature(error)}`;
      expect(arriving(from, () => 890_000)).toEqual([]);
      expect(arriving(from, () => 902_000)).toContain(problem);
      expect(arriving(from, () => -902_000)).toContain(problem);
    });
  });
  it.each<[string, string, (r: Request) => Partial<Request>, string]>([
    ["plain HTTP", "ram GetRole", () => ({ protocol: "http:" }), "is sent over http:"],
    [
      "another body",
      "ram GetRole",
      () => ({ body: new TextEncoder().encode("RoleName=other") }),
      signature("PayloadMismatch"),
    ],
    [
      "an unsigned header",
      "ram GetRole",
      (r) => ({ headers: { ...r.headers, "x-acs-extra": "1" } }),
      signature("UnsignedHeader"),
    ],
    [
      "no signature",
      "ram GetRole",
      (r) => ({ headers: { ...r.headers, authorization: undefined } }),
      signature("Unsigned"),
    ],
    [
      "another key",
      "Aliyun.FC.Alias",
      (r) => ({
        headers: {
          ...r.headers,
          authorization: String(r.headers.authorization).replace("audit-key", "other-key"),
        },
      }),
      signature("InvalidAccessKeyId.NotFound"),
    ],
    [
      "another object",
      "Aliyun.OSS.GetObject",
      () => ({ path: "/other.txt" }),
      signature("SignatureDoesNotMatch"),
    ],
    [
      "another version in a presigned URL",
      "Aliyun.OSS.PresignGetObject",
      (r) => ({ search: r.search + "&versionId=other" }),
      signature("SignatureDoesNotMatch"),
    ],
    [
      "another version of a message",
      "Aliyun.MNS.SendMessage",
      (r) => ({ headers: { ...r.headers, "x-mns-version": "2014-07-08" } }),
      signature("SignatureDoesNotMatch"),
    ],
    [
      "a queue in another account",
      "Aliyun.MNS.SendMessage",
      () => ({ host: "654321.mns.cn-hongkong.aliyuncs.com" }),
      "documented as",
    ],
    [
      "a receipt handle in percent encoding",
      "Aliyun.MNS.DeleteMessage",
      (r) => ({ search: r.search.replaceAll("+", "%2B") }),
      signature("SignatureDoesNotMatch"),
    ],
    [
      "logs that were changed",
      "Aliyun.SLS.PutLogs",
      (r) => ({ body: r.body.toReversed() }),
      signature("InvalidDigest"),
    ],
    [
      "a wrong size of its logs",
      "Aliyun.SLS.PutLogs",
      (r) => ({ headers: { ...r.headers, "x-log-bodyrawsize": String(r.body.length) } }),
      signature("PostBodyUncompressError"),
    ],
    [
      "another query for logs",
      "Aliyun.SLS.Project with every property",
      () => ({ search: "forceDelete=false" }),
      signature("SignatureDoesNotMatch"),
    ],
    [
      "a bucket in the path",
      "Aliyun.OSS.ListObjectsV2",
      () => ({ host: "oss-cn-hongkong.aliyuncs.com" }),
      "documented as <bucket>.oss-cn-hongkong.aliyuncs.com",
    ],
    [
      "an unknown OSS operation",
      "Aliyun.OSS.ListObjectsV2",
      () => ({ search: "website" }),
      "Unknown OSS request: GET /audit-bucket/?website=",
    ],
  ])("refuses a request with %s", (_, from, alter, problem) => {
    expect(audit({ captured: resend(from, alter) })).toContainEqual(
      expect.stringMatching(
        new RegExp(`^${from} in cn-hongkong.*${problem.replaceAll(/[.?/]/g, "\\$&")}`),
      ),
    );
  });
  it("wants every operation that src/ names among the requests", () => {
    const { requests } = repository.captured;
    const rest = requests.filter((r) => !/^DELETE .*\/aliases\//.test(r.method + " " + r.path));
    expect(audit({ captured: { problems: ["x could not be run"], requests: rest } })).toEqual([
      "x could not be run",
      "Aliyun.FC.Alias in cn-hongkong does not send DeleteAlias DELETE /2023-03-30/functions/audit/aliases/live",
      "Aliyun.FC.Alias in ap-southeast-1 does not send DeleteAlias DELETE /2023-03-30/functions/audit/aliases/live",
      expect.stringMatching(/^src\/FC\/Alias\.ts:\d+ sends DeleteAlias, which was not captured$/),
    ]);
  });
  it("wants every operation of a service with a copy from a resource or binding", () => {
    const { requests } = repository.captured;
    const captured = {
      problems: [],
      requests: requests.filter(
        (r) => r.from === "kms ListSecrets" || r.headers["x-acs-action"] !== "ListSecrets",
      ),
    };
    expect(audit({ captured })).toEqual([
      expect.stringMatching(/^Aliyun\.Secrets in cn-hongkong does not send ListSecrets /),
      expect.stringMatching(/^Aliyun\.Secrets in ap-southeast-1 does not send ListSecrets /),
      expect.stringMatching(
        /^src\/SecretsProvider\.ts:\d+ sends ListSecrets, which no scenario in scripts\/lib\/scenarios\.mjs does$/,
      ),
    ]);
  });
  it("wants one request from every call of a binding, in every region", () => {
    const { requests } = repository.captured;
    const from = "Aliyun.OSS.HeadObject of a version";
    const own = requests.filter((r) => r.from === from);
    const audited = (sent: Request[]) => audit({ captured: { problems: [], requests: sent } });
    expect(audited(requests.filter((r) => r.from !== from))).toEqual([
      from + " in cn-hongkong sends this many requests: 0, documented as 1",
      from + " in ap-southeast-1 sends this many requests: 0, documented as 1",
    ]);
    expect(audited([...requests, own[0]])).toEqual([
      from + " in cn-hongkong sends this many requests: 2, documented as 1",
    ]);
  });
  it.each<[string, (r: Request) => Partial<Request>, string]>([
    [
      "Aliyun.OSS.GetObject",
      () => ({ method: "HEAD" }),
      "HeadObject HEAD /a%20folder/one%2Btwo.txt, documented as GetObject GET /a%20folder/one%2Btwo.txt",
    ],
    [
      "Aliyun.OSS.HeadObject",
      () => ({ path: "/a%20folder/one+two.txt" }),
      "HeadObject HEAD /a%20folder/one+two.txt, documented as HeadObject HEAD /a%20folder/one%2Btwo.txt",
    ],
    [
      "Aliyun.OSS.DeleteObject of a version",
      () => ({ search: "" }),
      "DeleteObject DELETE /a%20folder/one%2Btwo.txt, documented as DeleteObject DELETE /a%20folder/one%2Btwo.txt?versionId=CAEQ%2F1%2B2%3D",
    ],
    [
      "Aliyun.OSS.CopyObject",
      (r) => ({ headers: { ...r.headers, "x-oss-copy-source": "/audit-bucket/other.txt" } }),
      'the headers [["x-oss-copy-source","/audit-bucket/other.txt"]], documented as [["x-oss-copy-source","/audit-bucket/a%20folder/one%2Btwo.txt"]]',
    ],
    [
      "Aliyun.OSS.CopyObject",
      () => ({ host: "audit-bucket.oss-cn-hongkong.aliyuncs.com" }),
      "to the bucket audit-bucket, documented as audit-copy",
    ],
    [
      "Aliyun.OSS.PutObject",
      () => ({ body: new Uint8Array() }),
      'the body 0 bytes "", documented as 4 bytes "text"',
    ],
    [
      "ram GetRole",
      (r) => ({ headers: { ...r.headers, "x-acs-action": "GetUser" } }),
      "GetUser POST /?Format=JSON, documented as GetRole POST /?Format=JSON",
    ],
    [
      "Aliyun.OSS.GetObject",
      () => ({ body: new Uint8Array([0xef, 0xbb, 0xbf]) }),
      'the body 3 bytes "\\xef\\xbb\\xbf", documented as 0 bytes ""',
    ],
    [
      "Aliyun.OSS.DeleteObjects",
      (r) => ({ body: new Uint8Array([0xef, 0xbb, 0xbf, ...r.body]) }),
      `the body ${DELETE_BODY.length + 3} bytes "\\xef\\xbb\\xbf${DELETE_BODY}", documented as ${DELETE_BODY.length} bytes "${DELETE_BODY}"`,
    ],
    [
      "Aliyun.MNS.ReceiveMessage",
      () => ({ search: "waitseconds=30" }),
      "ReceiveMessage GET 123456.mns.cn-hongkong.aliyuncs.com/queues/audit-queue/messages?waitseconds=30, documented as ReceiveMessage GET 123456.mns.cn-hongkong.aliyuncs.com/queues/audit-queue/messages",
    ],
    [
      "Aliyun.MNS.SendMessage from a VPC",
      () => ({ host: "123456.mns.cn-hongkong.aliyuncs.com" }),
      "SendMessage POST 123456.mns.cn-hongkong.aliyuncs.com/queues/audit-queue/messages, documented as SendMessage POST 123456.mns.cn-hongkong-internal.aliyuncs.com/queues/audit-queue/messages",
    ],
    [
      "Aliyun.SLS.GetLogs",
      () => ({ path: "/logstores/other/logs" }),
      "GetLogsV2 POST audit-project.cn-hongkong.log.aliyuncs.com/logstores/other/logs, documented as GetLogsV2 POST audit-project.cn-hongkong.log.aliyuncs.com/logstores/audit-store/logs",
    ],
    [
      "Aliyun.CR.GetAuthorizationToken",
      () => ({ body: new TextEncoder().encode("ExpiresInHours=2&InstanceId=cri-audit") }),
      'the body 37 bytes "ExpiresInHours=2&InstanceId=cri-audit", documented as 37 bytes "ExpiresInHours=1&InstanceId=cri-audit"',
    ],
    [
      "Aliyun.OSS.PutObject",
      (r) => ({ body: new Uint8Array([...r.body, 0xff]) }),
      'the body 5 bytes "text\\xff", documented as 4 bytes "text"',
    ],
  ])("wants the documented request of %s", (from, alter, problem) => {
    expect(audit({ captured: resend(from, alter) })).toContain(
      `${from} in cn-hongkong sends ${problem}`,
    );
  });
  it.each([
    ['c.rpc("ram", name, {}, z.unknown())', "sends an operation this audit cannot read"],
    ['c.rpc(service, "GetRole", {}, z.unknown())', "sends an operation this audit cannot read"],
    ['c["rpc"]("ram", "GetRole", {}, z.unknown())', "takes `rpc` off the client"],
    ["call(c.fc)", "takes `fc` off the client"],
    ["const { fcRaw } = c", "takes `fcRaw` off the client"],
    ["signAcs3Request(request)", "signs a request outside src/Protocol/client.ts"],
    ['c.rpc("ram", "GetUser", {}, z.unknown())', undefined],
    ['c.rpc("ram", old ? "GetUser" : "GetRole", {}, z.unknown())', undefined],
    ['(yield* client()).rpc("ram", "GetUserr", {}, z.unknown())', "sends GetUserr, which"],
  ])("reads the operation of %s", (code, problem) => {
    const files = {
      ...repository.files,
      "src/RAM/extra.ts": `export const extra = function* () {\n  ${code};\n};\n`,
    };
    expect(audit({ files })).toEqual(
      problem ? [expect.stringContaining("src/RAM/extra.ts:2 " + problem)] : [],
    );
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
        manifest: { ...manifest, exports: { ...manifest.exports, "./NAS": "./dist/NAS.js" } },
      }),
    ).toHaveLength(2);
    expect(
      audit({ manifest: { ...manifest, dependencies: { "@alicloud/fc20230330": "^4.0.0" } } }),
    ).toEqual(["package.json depends on @alicloud/fc20230330 at runtime"]);
  });
});
