// The mock account decides what a caller may do. Every binding test relies on
// it, so this file checks the mock itself against what OSS documents.
import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import { ossOperation } from "../scripts/lib/official.mjs";
import { emulateServices } from "../scripts/lib/services.mjs";
import * as Aliyun from "../src/index.ts";
import { inCloud, nodeFunction, type World } from "./world.ts";

const { AliyunBindings, FC, OSS, RAM } = Aliyun;
type Request = Partial<Omit<Parameters<typeof ossOperation>[0], "query">> & { query?: string };
const describeRequest = ({ query, ...request }: Request) =>
  ossOperation({
    method: "GET",
    bucket: "b",
    key: "",
    headers: {},
    ...request,
    query: new URLSearchParams(query),
  });
const needsOf = (request: Request) =>
  describeRequest(request).needs.map((n) => `${n.action} ${n.bucket}${n.key ? "/" + n.key : ""}`);

describe("ossOperation", () => {
  it.each<[string, Request, string[]]>([
    ["GET object", { key: "k" }, ["oss:GetObject b/k"]],
    ["HEAD object", { method: "HEAD", key: "k" }, ["oss:GetObject b/k"]],
    [
      "GET a version",
      { key: "k", query: "versionId=v1" },
      ["oss:GetObject b/k", "oss:GetObjectVersion b/k"],
    ],
    [
      "HEAD a version",
      { method: "HEAD", key: "k", query: "versionId=v1" },
      ["oss:GetObject b/k", "oss:GetObjectVersion b/k"],
    ],
    [
      "presigned GET of a version",
      { key: "k", query: "versionId=v1&x-oss-expires=60&response-content-type=text/plain" },
      ["oss:GetObject b/k", "oss:GetObjectVersion b/k"],
    ],
    ["PUT object", { method: "PUT", key: "k" }, ["oss:PutObject b/k"]],
    [
      "PUT object with tags and an ACL",
      {
        method: "PUT",
        key: "k",
        headers: { "x-oss-tagging": "a=b", "x-oss-object-acl": "private" },
      },
      ["oss:PutObject b/k", "oss:PutObjectTagging b/k", "oss:PutObjectAcl b/k"],
    ],
    [
      "copy",
      { method: "PUT", key: "k", headers: { "x-oss-copy-source": "/from/a%20b" } },
      ["oss:PutObject b/k", "oss:GetObject from/a b"],
    ],
    [
      "copy of a version",
      { method: "PUT", key: "k", headers: { "x-oss-copy-source": "/from/a?versionId=v%2B1" } },
      ["oss:PutObject b/k", "oss:GetObject from/a", "oss:GetObjectVersion from/a"],
    ],
    ["DELETE object", { method: "DELETE", key: "k" }, ["oss:DeleteObject b/k"]],
    [
      "DELETE a version",
      { method: "DELETE", key: "k", query: "versionId=v1" },
      ["oss:DeleteObject b/k", "oss:DeleteObjectVersion b/k"],
    ],
    [
      "delete many",
      {
        method: "POST",
        query: "delete",
        deleted: [{ Key: "x" }, { Key: "y", VersionId: "v1" }],
      },
      ["oss:DeleteObject b/x", "oss:DeleteObject b/y", "oss:DeleteObjectVersion b/y"],
    ],
    ["GET object tags", { key: "k", query: "tagging" }, ["oss:GetObjectTagging b/k"]],
    [
      "GET the tags of a version",
      { key: "k", query: "tagging&versionId=v1" },
      ["oss:GetObjectVersionTagging b/k"],
    ],
    ["list objects", { query: "list-type=2&prefix=a&max-keys=10" }, ["oss:ListObjects b"]],
    ["list versions", { query: "versions&prefix=a" }, ["oss:ListObjectVersions b"]],
    ["GET bucket policy", { query: "policy" }, ["oss:GetBucketPolicy b"]],
    ["PUT bucket policy", { method: "PUT", query: "policy" }, ["oss:PutBucketPolicy b"]],
    ["DELETE bucket policy", { method: "DELETE", query: "policy" }, ["oss:DeleteBucketPolicy b"]],
    ["GET bucket info", { query: "bucketInfo" }, ["oss:GetBucketInfo b"]],
    [
      "PUT bucket with an ACL",
      { method: "PUT", headers: { "x-oss-acl": "private" } },
      ["oss:PutBucket b", "oss:PutBucketAcl b"],
    ],
    ["DELETE bucket", { method: "DELETE" }, ["oss:DeleteBucket b"]],
  ])("derives what %s needs", (_, request, needs) => {
    expect(needsOf(request)).toEqual(needs);
  });
  it.each<[string, Request]>([
    ["a subresource it has no permission for", { query: "website" }],
    ["two subresources", { query: "acl&policy" }],
    ["the old list API", { query: "list-type=1" }],
    ["a method the subresource does not have", { method: "DELETE", query: "bucketInfo" }],
    ["a bucket with a version", { query: "policy&versionId=v1" }],
    [
      "a copy source it cannot read",
      { method: "PUT", key: "k", headers: { "x-oss-copy-source": "k" } },
    ],
  ])("refuses %s", (_, request) => {
    expect(() => describeRequest(request)).toThrow(/Unknown OSS request|Unreadable/);
  });
});

describe("needsOf", () => {
  const services = emulateServices({ region: "cn-hongkong", account: "1" });
  services.addKey("key-1");
  services.rpc("kms", "CreateAlias", { AliasName: "alias/app", KeyId: "key-1" });
  const value = { VersionId: "1", SecretData: "a" };
  services.rpc("kms", "CreateSecret", { ...value, SecretName: "plain" });
  services.rpc("kms", "CreateSecret", {
    ...value,
    SecretName: "sealed",
    EncryptionKeyId: "alias/app",
  });
  it.each<[string, Record<string, string>, string[]]>([
    ["Encrypt", { KeyId: "key-1" }, ["kms:Encrypt key/key-1"]],
    ["Encrypt", { KeyId: "alias/app" }, ["kms:Encrypt key/key-1"]],
    ["GenerateDataKey", { KeyId: "alias/app" }, ["kms:GenerateDataKey key/key-1"]],
    ["DescribeKey", { KeyId: "alias/app" }, ["kms:DescribeKey key/key-1"]],
    ["Encrypt", { KeyId: "alias/gone" }, ["kms:Encrypt key/alias/gone"]],
    [
      "UpdateAlias",
      { AliasName: "alias/app", KeyId: "key-2" },
      ["kms:UpdateAlias alias/app", "kms:UpdateAlias key/key-2"],
    ],
    ["GetSecretValue", { SecretName: "plain" }, ["kms:GetSecretValue secret/plain"]],
    ["PutSecretValue", { SecretName: "plain" }, ["kms:PutSecretValue secret/plain"]],
    [
      "GetSecretValue",
      { SecretName: "sealed" },
      ["kms:GetSecretValue secret/sealed", "kms:Decrypt key/key-1"],
    ],
    [
      "PutSecretValue",
      { SecretName: "sealed" },
      ["kms:PutSecretValue secret/sealed", "kms:GenerateDataKey key/key-1"],
    ],
    ["DescribeSecret", { SecretName: "sealed" }, ["kms:DescribeSecret secret/sealed"]],
    ["DeleteSecret", { SecretName: "sealed" }, ["kms:DeleteSecret secret/sealed"]],
    [
      "CreateSecret",
      { SecretName: "new", EncryptionKeyId: "alias/app" },
      ["kms:CreateSecret *", "kms:GenerateDataKey key/key-1"],
    ],
    ["CreateSecret", { SecretName: "new" }, ["kms:CreateSecret *"]],
  ])("derives what %s of %j needs", (action, form, needs) => {
    const found = services.needsOf("kms", action, form);
    expect(found.map((need) => `${need.action} ${need.resource}`)).toEqual(needs);
  });
});

describe("a function's role", () => {
  type Statement = Aliyun.RAM.RamPolicyStatement;
  const objects = "acs:oss:*:*:vault-test/*";
  const vault = "acs:oss:*:*:vault-test";
  const allow = (Action: string[], Resource: string): Statement => ({
    Effect: "Allow",
    Action,
    Resource,
  });
  const deny = (Action: string[], Resource: string): Statement => ({
    Effect: "Deny",
    Action,
    Resource,
  });
  /** Deploy a function whose role has exactly these statements, and a bucket with two versions of `a`. */
  const setUp = async (w: World, Statement: Statement[]) => {
    await w.deploy(
      Effect.gen(function* () {
        yield* OSS.Bucket("Vault", { bucketName: "vault-test" });
        const role = yield* RAM.Role("Role", { trustService: "fc.aliyuncs.com" });
        const policy = yield* RAM.Policy("Policy", { document: { Version: "1", Statement } });
        yield* RAM.RolePolicyAttachment("Attachment", {
          roleName: role.roleName,
          policyName: policy.policyName,
        });
        yield* FC.Function("App", { ...nodeFunction, functionName: "app", ramRole: role });
      }),
    );
    const bucket = w.cloud.buckets.get("vault-test");
    if (!bucket) throw Error("No bucket");
    bucket.versioning = "Enabled";
    await w.runWith(
      w.accountEnvironment,
      Effect.gen(function* () {
        const put = yield* OSS.PutObject({ bucketName: "vault-test" });
        yield* put({ key: "a", body: "old" });
        yield* put({ key: "a", body: "new" });
      }),
    );
    return bucket.versions.get("a")?.[0].id ?? "";
  };
  type Client = Effect.Success<ReturnType<typeof AliyunBindings.withClient>>;
  /** Send one request as the function, and report its status and which permissions it lacked. */
  const statusOf = async <E>(w: World, request: (c: Client) => Effect.Effect<unknown, E>) => {
    w.cloud.decisions.length = 0;
    const status = await w.runIn(
      "app",
      AliyunBindings.withClient().pipe(
        Effect.flatMap((c): Effect.Effect<unknown, unknown> => request(c)),
        Effect.match({
          onSuccess: () => 200,
          onFailure: (e) => (e as { status: number }).status,
        }),
      ),
    );
    return [status, w.cloud.decisions.filter((d) => !d.allowed).map((d) => d.action)];
  };
  const read = (versionId?: string) => (c: Client) =>
    c.oss("vault-test", "GET", { versionId }, { key: "a" });
  const remove = (versionId?: string) => (c: Client) =>
    c.oss("vault-test", "DELETE", { versionId }, { key: "a" });
  const copy = (source: string) => (c: Client) =>
    c.oss("vault-test", "PUT", {}, { key: "b", headers: { "x-oss-copy-source": source } });

  it(
    "gets 403 for an action no statement allows",
    inCloud(async (w) => {
      const old = await setUp(w, [
        allow(["oss:GetObject", "oss:PutObject", "oss:DeleteObject"], objects),
      ]);
      expect(await statusOf(w, read())).toEqual([200, []]);
      expect(await statusOf(w, read(old))).toEqual([403, ["oss:GetObjectVersion"]]);
      expect(await statusOf(w, copy("/vault-test/a"))).toEqual([200, []]);
      expect(await statusOf(w, copy("/vault-test/a?versionId=" + old))).toEqual([
        403,
        ["oss:GetObjectVersion"],
      ]);
      expect(await statusOf(w, copy("/other-test/a"))).toEqual([403, ["oss:GetObject"]]);
      expect(await statusOf(w, remove(old))).toEqual([403, ["oss:DeleteObjectVersion"]]);
      expect(await statusOf(w, (c) => c.list("vault-test", ""))).toEqual([
        403,
        ["oss:ListObjects"],
      ]);
      expect(await statusOf(w, (c) => c.oss("vault-test", "GET", { policy: "" }))).toEqual([
        403,
        ["oss:GetBucketPolicy"],
      ]);
      expect(await statusOf(w, remove())).toEqual([200, []]);
    }),
  );
  it(
    "needs the action on an object for the action on its version to help",
    inCloud(async (w) => {
      const old = await setUp(w, [
        allow(["oss:GetObjectVersion", "oss:DeleteObjectVersion"], objects),
      ]);
      expect(await statusOf(w, read(old))).toEqual([403, ["oss:GetObject"]]);
      expect(await statusOf(w, remove(old))).toEqual([403, ["oss:DeleteObject"]]);
    }),
  );
  it(
    "gets 403 for what a statement denies, whatever another one allows",
    inCloud(async (w) => {
      const old = await setUp(w, [
        allow(["oss:*"], objects),
        allow(["oss:*"], vault),
        deny(["oss:GetObjectVersion", "oss:DeleteObjectVersion"], objects),
        deny(["oss:*Policy"], vault),
      ]);
      expect(await statusOf(w, read())).toEqual([200, []]);
      expect(await statusOf(w, read(old))).toEqual([403, ["oss:GetObjectVersion"]]);
      expect(await statusOf(w, remove(old))).toEqual([403, ["oss:DeleteObjectVersion"]]);
      const twoKeys =
        "<Delete><Object><Key>a</Key></Object><Object><Key>a</Key>" +
        `<VersionId>${old}</VersionId></Object></Delete>`;
      expect(
        await statusOf(w, (c) => c.oss("vault-test", "POST", { delete: "" }, { body: twoKeys })),
      ).toEqual([403, ["oss:DeleteObjectVersion"]]);
      expect(w.cloud.buckets.get("vault-test")?.versions.get("a")).toHaveLength(2);
      expect(await statusOf(w, (c) => c.oss("vault-test", "DELETE", { policy: "" }))).toEqual([
        403,
        ["oss:DeleteBucketPolicy"],
      ]);
      expect(await statusOf(w, (c) => c.list("vault-test", ""))).toEqual([200, []]);
    }),
  );
  it(
    "cannot send a request the mock does not know",
    inCloud(async (w) => {
      await setUp(w, [allow(["oss:*"], objects), allow(["oss:*"], vault)]);
      expect(await statusOf(w, (c) => c.oss("vault-test", "GET", { website: "" }))).toEqual([
        400,
        [],
      ]);
    }),
  );
});
