import { describe, expect, it } from "vitest";
import { Arn, RAM } from "../src/index.ts";

const allow = (
  Action: string | string[],
  Resource: string | string[],
  Condition?: RAM.RamPolicyCondition,
): RAM.RamPolicyStatement => ({
  Effect: "Allow",
  Action,
  Resource,
  ...(Condition && { Condition }),
});
const deny = (Action: string, Resource: string, Condition?: RAM.RamPolicyCondition) => ({
  ...allow(Action, Resource, Condition),
  Effect: "Deny" as const,
});
const policy = (...Statement: RAM.RamPolicyStatement[]): RAM.RamPolicyDocument => ({
  Version: "1",
  Statement,
});

describe("Arn", () => {
  it("builds the name of each service's resources", () => {
    expect([
      Arn.ossArn("logs"),
      Arn.ossArn("logs", "*"),
      Arn.ossArn("logs", "2026/a:b"),
      Arn.fcArn("cn-hongkong", "123", "functions/api"),
      Arn.ramArn("123", "role/app"),
      Arn.kmsArn("cn-hongkong", "123", "key/k-1"),
      Arn.mnsArn("cn-hongkong", "123", "/queues/jobs"),
      Arn.slsArn("cn-hongkong", "123", "project/app/logstore/web"),
      Arn.rdsArn("cn-hongkong", "123", "dbinstance/pgm-1"),
      Arn.crArn("cn-hongkong", "123", "repository/cri-1/app/web"),
      Arn.alidnsArn("123", "domain/example.com"),
      Arn.vpcArn("cn-hongkong", "123", "vpc/vpc-1"),
      Arn.ecsArn("cn-hongkong", "123", "securitygroup/sg-1"),
    ]).toEqual([
      "acs:oss:*:*:logs",
      "acs:oss:*:*:logs/*",
      "acs:oss:*:*:logs/2026/a:b",
      "acs:fc:cn-hongkong:123:functions/api",
      "acs:ram::123:role/app",
      "acs:kms:cn-hongkong:123:key/k-1",
      "acs:mns:cn-hongkong:123:/queues/jobs",
      "acs:log:cn-hongkong:123:project/app/logstore/web",
      "acs:rds:cn-hongkong:123:dbinstance/pgm-1",
      "acs:cr:cn-hongkong:123:repository/cri-1/app/web",
      "acs:alidns::123:domain/example.com",
      "acs:vpc:cn-hongkong:123:vpc/vpc-1",
      "acs:ecs:cn-hongkong:123:securitygroup/sg-1",
    ]);
  });
  it.each(["acs:oss:*:*:logs/a:b", "acs:ram::123:role/app", "acs:fc:cn-hongkong:123:functions/a"])(
    "parses %s and builds it again",
    (arn) => {
      expect(Arn.acsArn(Arn.parseAcsArn(arn))).toBe(arn);
      expect(Arn.isAcsArn(arn)).toBe(true);
    },
  );
  it.each([
    "",
    "*",
    "arn:aws:s3:::logs",
    "acs:oss:*:logs",
    "acs:oss:*:*:",
    "acs::*:*:a",
    "acs:oss:*:*:a\n",
  ])("refuses %j", (arn) => {
    expect(Arn.isAcsArn(arn)).toBe(false);
    expect(() => Arn.parseAcsArn(arn)).toThrow(/Malformed ACS resource name/);
  });
  it("refuses to build a name with an invalid field", () => {
    expect(() => Arn.fcArn("cn:hongkong", "123", "functions/a")).toThrow(/region/);
    expect(() => Arn.ossArn("")).toThrow(/resource/);
  });
});

describe("validatePolicyDocument", () => {
  it("accepts wildcards, arrays and conditions", () => {
    const document = policy(
      allow(["oss:Get*", "oss:ListObject?"], ["acs:oss:*:*:logs/*", "acs:oss:*:*:logs"], {
        IpAddress: { "acs:SourceIp": ["10.0.0.0/8"] },
        Bool: { "acs:SecureTransport": true },
      }),
      deny("*", "*"),
    );
    expect(RAM.validatePolicyDocument(document)).toEqual(document);
  });
  it.each([
    ["version", { ...policy(allow("oss:GetObject", "*")), Version: "2012-10-17" }, /Version/],
    ["no statements", policy(), /Statement/],
    [
      "effect",
      { Version: "1", Statement: [{ Effect: "allow", Action: "*", Resource: "*" }] },
      /Effect/,
    ],
    ["no actions", policy(allow([], "*")), /Action/],
    ["a blank action", policy(allow(" ", "*")), /Action/],
    ["an action without a service", policy(allow("GetObject", "*")), /Action/],
    ["no resources", policy(allow("oss:GetObject", [])), /Resource/],
    [
      "no resource field",
      { Version: "1", Statement: [{ Effect: "Allow", Action: "*" }] },
      /Resource/,
    ],
    ["an AWS resource", policy(allow("oss:GetObject", "arn:aws:s3:::logs")), /Resource/],
    [
      "a misspelled condition",
      { Version: "1", Statement: [{ ...allow("*", "*"), Conditions: {} }] },
      /Conditions/,
    ],
    ["no document", undefined, /RAM policy document/],
  ])("refuses %s", (_, document, message) => {
    expect(() => RAM.validatePolicyDocument(document)).toThrow(message);
  });
  it("wants a principal in a trust policy", () => {
    const trust = (Principal: object) => ({
      Version: "1",
      Statement: [{ Effect: "Allow", Action: "sts:AssumeRole", Principal }],
    });
    expect(RAM.validateTrustDocument(trust({ Service: "fc.aliyuncs.com" }))).toBeTruthy();
    expect(() => RAM.validateTrustDocument(trust({}))).toThrow(/principal/);
    expect(() => RAM.validateTrustDocument(trust({ AWS: "*" }))).toThrow(/AWS/);
  });
});

describe("canonicalizePolicyDocument", () => {
  it("ignores order, duplicates and the form of single values", () => {
    const one = policy(
      allow(["oss:PutObject", "oss:GetObject"], "acs:oss:*:*:a/*", {
        StringLike: { "oss:Prefix": ["b", "a"] },
        Bool: { "acs:SecureTransport": true },
      }),
      deny("oss:*", "acs:oss:*:*:b"),
    );
    const other = {
      Statement: [
        { Resource: ["acs:oss:*:*:b"], Action: ["oss:*"], Effect: "Deny", Condition: {} },
        {
          Condition: {
            Bool: { "acs:SecureTransport": ["true"] },
            StringLike: { "oss:Prefix": ["a", "b", "a"] },
          },
          Resource: ["acs:oss:*:*:a/*"],
          Action: ["oss:GetObject", "oss:PutObject", "oss:GetObject"],
          Effect: "Allow",
        },
      ],
      Version: "1",
    };
    expect(RAM.canonicalizePolicyDocument(one)).toBe(RAM.canonicalizePolicyDocument(other));
    expect(RAM.canonicalizePolicyDocument(one)).not.toBe(
      RAM.canonicalizePolicyDocument(policy(...one.Statement.slice(1))),
    );
  });
});

describe("policyFromStatements", () => {
  it("joins statements only where the access stays the same", () => {
    const a = "acs:oss:*:*:a/*",
      b = "acs:oss:*:*:b/*";
    const { Statement } = RAM.policyFromStatements([
      allow("oss:GetObject", a),
      allow("oss:PutObject", a),
      allow("oss:GetObject", b),
      allow("oss:PutObject", b, { Bool: { "acs:SecureTransport": true } }),
      allow("oss:GetObject", a),
    ]);
    expect(Statement).toHaveLength(3);
    const may = (action: string, resource: string) =>
      RAM.evaluateRamPolicy([{ Version: "1", Statement }], { action, resource }).allowed;
    expect(may("oss:PutObject", "acs:oss:cn:1:a/x")).toBe(true);
    expect(may("oss:GetObject", "acs:oss:cn:1:b/x")).toBe(true);
    expect(may("oss:PutObject", "acs:oss:cn:1:b/x")).toBe(false);
  });
});

describe("evaluateRamPolicy", () => {
  const request = { action: "oss:GetObject", resource: "acs:oss:oss-cn-hongkong:123:logs/2026/a" };
  const decide = (statements: RAM.RamPolicyStatement[], change: Partial<RAM.RamRequest> = {}) =>
    RAM.evaluateRamPolicy(statements.length ? [policy(...statements)] : [], {
      ...request,
      ...change,
    }).decision;

  it("denies what no policy allows", () => {
    expect(decide([])).toBe("ImplicitDeny");
    expect(decide([allow("oss:PutObject", "*")])).toBe("ImplicitDeny");
    expect(decide([allow("oss:GetObject", "acs:oss:*:*:other/*")])).toBe("ImplicitDeny");
  });
  it("lets an explicit deny win in any order and across policies", () => {
    const statements = [allow("*", "*"), deny("oss:Get*", "acs:oss:*:*:logs/2026/*")];
    expect(decide(statements)).toBe("ExplicitDeny");
    expect(decide(statements.toReversed())).toBe("ExplicitDeny");
    expect(
      RAM.evaluateRamPolicy(
        statements.map((s) => policy(s)),
        request,
      ),
    ).toEqual({ allowed: false, decision: "ExplicitDeny" });
    expect(decide(statements, { resource: "acs:oss:oss-cn-hongkong:123:logs/2025/a" })).toBe(
      "Allow",
    );
  });
  it.each([
    ["oss:*", "*", "Allow"],
    ["OSS:getobject", "acs:oss:*:*:logs/*", "Allow"],
    ["oss:GetObjec?", "acs:oss:*:*:logs/????/a", "Allow"],
    ["oss:GetObject?", "*", "ImplicitDeny"],
    ["oss:GetObject", "acs:oss:*:*:logs", "ImplicitDeny"],
    ["oss:GetObject", "acs:oss:*:*:LOGS/*", "ImplicitDeny"],
    ["oss:GetObject", "acs:oss:oss-cn-shanghai:*:logs/*", "ImplicitDeny"],
    // The bucket "log" does not reach the bucket "logs".
    ["oss:GetObject", "acs:oss:*:*:log/*", "ImplicitDeny"],
  ])("matches %s on %s: %s", (action, resource, decision) => {
    expect(decide([allow(action, resource)])).toBe(decision);
  });
  it("fails closed when a condition cannot be settled", () => {
    const secure = { Bool: { "acs:SecureTransport": "true" } };
    const context = { "acs:SecureTransport": true };
    expect(decide([allow("*", "*", secure)])).toBe("ImplicitDeny");
    expect(decide([allow("*", "*", secure)], { context })).toBe("Allow");
    expect(decide([allow("*", "*"), deny("*", "*", secure)])).toBe("ExplicitDeny");
    expect(
      decide([allow("*", "*"), deny("*", "*", secure)], {
        context: { "acs:SecureTransport": false },
      }),
    ).toBe("Allow");
    const unknown = { DateLessThan: { "acs:CurrentTime": "2030-01-01T00:00:00Z" } };
    expect(decide([allow("*", "*", unknown)], { context: { "acs:CurrentTime": "2026" } })).toBe(
      "ImplicitDeny",
    );
  });
  it("reads several values as alternatives, and as exclusions under a negated operator", () => {
    const context = { "oss:Prefix": "b/1" };
    expect(
      decide([allow("*", "*", { StringLike: { "oss:Prefix": ["a/*", "b/*"] } })], { context }),
    ).toBe("Allow");
    expect(
      decide([allow("*", "*", { StringNotLike: { "oss:Prefix": ["a/*", "b/*"] } })], { context }),
    ).toBe("ImplicitDeny");
  });
  it("answers quickly for a pattern with many wildcards", () => {
    const started = performance.now();
    expect(RAM.matchWildcard("*a".repeat(40) + "b", "a".repeat(5000))).toBe(false);
    expect(performance.now() - started).toBeLessThan(500);
  });
  it("refuses a malformed policy", () => {
    expect(() => decide([allow("oss:GetObject", "logs")])).toThrow(/Resource/);
  });
});
