import { randomUUID } from "node:crypto";
import * as Alchemist from "alchemy/Alchemist";
import { Effect, Redacted } from "effect";
import { afterEach, expect, it, vi } from "vitest";
import stack from "../examples/fullstack/alchemy.run.ts";
import { cleanUp, inspect, web } from "../examples/fullstack/functions.ts";
import { mockAlibabaCloud } from "./mockAlibabaCloud.ts";

afterEach(() => void vi.unstubAllEnvs());

const RESOURCES = 21;
type Cloud = Awaited<ReturnType<typeof mockAlibabaCloud>>;
/** The names Alchemy generates have the logical ID in them. */
const functionOf = (cloud: Cloud, id: string) => {
  const row = [...cloud.fc.values()].find((r) =>
    new RegExp(`-${id}-[^/]+$`).test(String(r.triggerName ? "" : r.functionName)),
  );
  if (!row) throw new Error("No function " + id);
  return row;
};
/** What the role of a function may do, and on how many resources. */
const grantsOf = (cloud: Cloud, id: string) => {
  const role = cloud.ram.roles.get(cloud.ram.roleOf(String(functionOf(cloud, id).role)));
  const statements = [...(role?.attached ?? [])].flatMap((key) => {
    const policy = cloud.ram.policies.get(key.replace("Custom:", ""));
    const version = policy?.versions.find((v) => v.IsDefaultVersion);
    return version ? JSON.parse(version.PolicyDocument).Statement : [];
  });
  return Object.fromEntries(
    statements.flatMap(({ Action, Resource }) =>
      [Action].flat().map((action) => [action, [Resource].flat().length]),
    ),
  );
};

it("plans, deploys, runs, re-applies and destroys the fullstack example", async () => {
  const cloud = await mockAlibabaCloud();
  const pem = (kind: string, body: string) =>
    `-----BEGIN ${kind}-----\n${body}\n-----END ${kind}-----\n`;
  const keyMaterial = randomUUID();
  const inSecretsManager = {
    RDS_PASSWORD: randomUUID(),
    REDIS_PASSWORD: "Aa1!" + randomUUID().slice(0, 20),
    APP_TOKEN: randomUUID(),
    TLS_PRIVATE_KEY: pem("PRIVATE KEY", keyMaterial),
  };
  for (const [name, SecretData] of Object.entries(inSecretsManager))
    cloud.services.rpc("kms", "CreateSecret", {
      SecretName: "example-app/staging/" + name,
      VersionId: "1",
      SecretData,
    });
  const passphrase = randomUUID();
  const environment = {
    ALCHEMY_STATE_PASSPHRASE: passphrase,
    DEPLOY_DOMAIN: "app.example.app",
    ALIYUN_ZONE_ID: "cn-hongkong-b",
    FC_CODE_BUCKET: "fixture",
    FC_CODE_KEY: "fixture",
    FC_CODE_SHA256: "a".repeat(64),
    TLS_CERTIFICATE: pem("CERTIFICATE", "fixture"),
    ALIBABA_CLOUD_ACCESS_KEY_ID: cloud.credentials.accessKeyId,
    ALIBABA_CLOUD_ACCESS_KEY_SECRET: Redacted.value(cloud.credentials.accessKeySecret),
    ALIBABA_CLOUD_ENDPOINT_OVERRIDE: cloud.credentials.endpointOverride,
    // Empty variables count as missing.
    ALIBABA_CLOUD_ACCOUNT_ID: "  ",
    ALIBABA_CLOUD_REGION_ID: " ",
    ALIBABA_CLOUD_SECURITY_TOKEN: "   ",
  };
  const deployer = () => {
    for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
  };
  deployer();
  const { RDS_PASSWORD, REDIS_PASSWORD, APP_TOKEN } = inSecretsManager;
  const secrets = [RDS_PASSWORD, REDIS_PASSWORD, APP_TOKEN, keyMaterial, passphrase];
  const run = (operation: "deploy" | "destroy") =>
    Effect.gen(function* () {
      const plan = yield* Alchemist.plan({ stack, stage: "staging", operation });
      for (const secret of secrets) expect(JSON.stringify(plan.resources)).not.toContain(secret);
      yield* Alchemist.apply(plan);
      return plan.summary;
    }).pipe(Effect.scoped, Effect.provide(Alchemist.layer()), Effect.runPromise);
  /** Call a function as Function Compute does: with its environment and a session of its role. */
  const call = async <A>(
    id: string,
    handler: (event: Uint8Array, context: any) => Promise<A>,
    event: unknown,
  ) => {
    const {
      ALIBABA_CLOUD_ACCESS_KEY_ID: accessKeyId = "",
      ALIBABA_CLOUD_ACCESS_KEY_SECRET: accessKeySecret = "",
      ALIBABA_CLOUD_SECURITY_TOKEN: securityToken = "",
      ...own
    } = cloud.functionEnvironment(String(functionOf(cloud, id).functionName));
    vi.unstubAllEnvs();
    for (const [name, value] of Object.entries(own)) vi.stubEnv(name, value);
    try {
      return await handler(Buffer.from(JSON.stringify(event)), {
        credentials: { accessKeyId, accessKeySecret, securityToken },
        region: "cn-hongkong",
        accountId: "123456",
      });
    } finally {
      vi.unstubAllEnvs();
      deployer();
    }
  };

  try {
    expect((await run("deploy")).create).toBe(RESOURCES);

    // The network, and what is only reachable from it.
    expect(cloud.net.size).toBe(3);
    const uploads = [...cloud.buckets.values()].find((b) => b.config.has("cors"));
    expect(uploads?.acl).toBe("private");
    expect(uploads?.config.get("cors")).toContain("https://staging.app.example.app");
    expect(uploads?.config.get("publicAccessBlock")).toContain("<BlockPublicAccess>true");
    expect(uploads?.config.get("encryption")).toContain("<SSEAlgorithm>AES256");
    const [db] = cloud.db.values();
    expect(db).toMatchObject({
      SSLEnabled: "on",
      CAType: "aliyun",
      DBInstanceNetType: "Intranet",
      EngineVersion: "17.0",
      SecurityIps: "10.42.1.0/24",
      DeletionProtection: "true",
      DBName: "app_db",
      AccountType: "Normal",
      AccountPrivilege: "DBOwner",
    });
    expect(JSON.parse(db.ServerlessConfig)).toMatchObject({
      MinCapacity: 0.5,
      MaxCapacity: 2,
      AutoPause: true,
    });
    expect([...cloud.services.caches.values()]).toMatchObject([{ VpcId: db.VPCId, ssl: "Enable" }]);

    // Functions know the names of secrets, and never their values.
    const functions = ["web", "inspect", "cleanup"];
    for (const id of functions) {
      const row = functionOf(cloud, id);
      expect(row).toMatchObject({
        runtime: "nodejs22",
        vpcConfig: { vpcId: db.VPCId, vSwitchIds: [db.VSwitchId] },
        logConfig: { project: expect.any(String), logstore: expect.any(String) },
      });
      for (const secret of [...secrets, "postgresql://", "rediss://"])
        expect(JSON.stringify(row)).not.toContain(secret);
    }
    // Nobody wrote a policy, and every role has what the bindings of its function ask for.
    expect(Object.fromEntries(functions.map((id) => [id, grantsOf(cloud, id)]))).toEqual({
      web: {
        "kms:GetSecretValue": 3,
        "log:PostLogStoreLogs": 1,
        "oss:GetObject": 1,
        "oss:PutObject": 1,
      },
      inspect: { "log:PostLogStoreLogs": 1, "oss:GetObject": 1 },
      cleanup: { "log:PostLogStoreLogs": 1, "oss:DeleteObject": 1, "oss:ListObjects": 1 },
    });
    expect(cloud.ram.roles.size).toBe(functions.length + 1);

    // The address: its record comes before the domain that needs it.
    expect([...cloud.dns.values()]).toMatchObject([
      { RR: "staging.app", Value: "123456.cn-hongkong.fc.aliyuncs.com" },
    ]);
    expect(cloud.actions.indexOf("AddDomainRecord")).toBeGreaterThan(-1);
    expect(cloud.actions.indexOf("CreateCustomDomain")).toBeGreaterThan(
      cloud.actions.indexOf("AddDomainRecord"),
    );

    // The code of the functions, with the roles above.
    const request = (method: string, rawPath: string, token: string = APP_TOKEN) =>
      call("web", web, {
        rawPath,
        headers: { Authorization: "Bearer " + token },
        requestContext: { http: { method } },
      });
    expect(await request("GET", "/ready", "wrong")).toMatchObject({ statusCode: 401 });
    expect(await request("GET", "/ready")).toMatchObject({ statusCode: 200 });
    expect(await request("GET", "/nothing")).toMatchObject({ statusCode: 404 });
    const { name, url, headers } = JSON.parse((await request("POST", "/uploads")).body);
    const stored = await fetch(url, { method: "PUT", headers, body: "some text" });
    expect(stored.status).toBe(200);
    const link = JSON.parse((await request("GET", "/uploads/" + name)).body);
    expect(await (await fetch(link.url)).text()).toBe("some text");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const key = "uploads/" + name;
    expect(await call("inspect", inspect, { events: [{ oss: { object: { key } } }] })).toEqual([
      { key, size: 9, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) },
    ]);
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
    expect(await call("cleanup", cleanUp, {})).toEqual({ deleted: 1 });
    expect(uploads?.objects.size).toBe(0);

    // State is sealed with the passphrase.
    const state = cloud.buckets.get("alchemy-state-123456-cn-hongkong");
    const saved = [...(state?.objects.values() ?? [])].join("");
    expect(saved).toContain("__sealed__");
    for (const secret of secrets) expect(saved).not.toContain(secret);
    vi.stubEnv("ALCHEMY_STATE_PASSPHRASE", randomUUID());
    await expect(run("deploy")).rejects.toThrow();
    vi.stubEnv("ALCHEMY_STATE_PASSPHRASE", passphrase);

    expect((await run("deploy")).noop).toBe(RESOURCES);
    // Both databases are kept until a deployment gives them up.
    await expect(run("destroy")).rejects.toThrow();
    expect([cloud.db.size, cloud.services.caches.size]).toEqual([1, 1]);
    vi.stubEnv("DELETION_PROTECTION", "false");
    await run("deploy");
    await run("destroy");
    expect(cloud.net.size + cloud.fc.size + cloud.db.size + cloud.dns.size).toBe(0);
    expect(cloud.services.caches.size + cloud.ram.roles.size + cloud.ram.policies.size).toBe(0);
    expect(cloud.buckets.size).toBe(1);
  } finally {
    cloud.close();
  }
}, 60_000);
