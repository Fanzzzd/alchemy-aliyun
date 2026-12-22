import { it, expect, vi } from "vitest";
import * as Alchemist from "alchemy/Alchemist";
import { Effect, Redacted } from "effect";
import { randomUUID } from "node:crypto";
import stack, { schedules } from "../examples/fullstack/alchemy.run.ts";
import { mockAlibabaCloud } from "./mockAlibabaCloud.ts";

it("plans, deploys, re-applies, and destroys the fullstack example with sealed OSS state", async () => {
  const cloud = await mockAlibabaCloud();
  const secret = randomUUID();
  for (const name of [
    "FC_PRIVATE_KEY",
    "RDS_PASSWORD",
    "APP_SECRET",
    "CRON_SECRET",
    "OSS_ACCESS_KEY_ID",
    "OSS_ACCESS_KEY_SECRET",
    "ALCHEMY_STATE_PASSPHRASE",
  ])
    vi.stubEnv(name, secret);
  for (const name of ["FC_CODE_BUCKET", "FC_CODE_KEY", "FC_ROLE_ARN", "FC_CERTIFICATE"])
    vi.stubEnv(name, "fixture");
  vi.stubEnv("FC_CODE_SHA256", "a".repeat(64));
  vi.stubEnv("FC_CODE_CRC64", "   ");
  vi.stubEnv("ALIYUN_DNS_ZONE", "example.app");
  vi.stubEnv("ALIYUN_ZONE_ID", "cn-hongkong-b");
  vi.stubEnv("RDS_DELETION_PROTECTION", "true");
  vi.stubEnv("ALIBABA_CLOUD_ACCESS_KEY_ID", cloud.credentials.accessKeyId);
  vi.stubEnv("ALIBABA_CLOUD_ACCESS_KEY_SECRET", Redacted.value(cloud.credentials.accessKeySecret));
  vi.stubEnv("ALIBABA_CLOUD_ENDPOINT_OVERRIDE", cloud.credentials.endpointOverride);
  vi.stubEnv("ALIBABA_CLOUD_ACCOUNT_ID", "  ");
  vi.stubEnv("ALIBABA_CLOUD_REGION_ID", " ");
  vi.stubEnv("ALIBABA_CLOUD_SECURITY_TOKEN", "   ");
  const run = (operation: "deploy" | "destroy") =>
    Effect.gen(function* () {
      const plan = yield* Alchemist.plan({
        stack,
        stage: "staging",
        operation,
      });
      expect(JSON.stringify(plan.resources)).not.toContain(secret);
      yield* Alchemist.apply(plan);
      return plan.summary;
    }).pipe(Effect.scoped, Effect.provide(Alchemist.layer()), Effect.runPromise);
  try {
    expect((await run("deploy")).create).toBe(12);
    expect(cloud.net.size).toBe(3);
    expect(cloud.actions.indexOf("AddDomainRecord")).toBeGreaterThan(-1);
    expect(cloud.actions.indexOf("CreateCustomDomain")).toBeGreaterThan(
      cloud.actions.indexOf("AddDomainRecord"),
    );
    expect(cloud.actions).toContain("ModifyDBInstanceSSL");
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
    const web = [...cloud.fc.values()].find((r) => String(r.functionName).includes("-web-"));
    expect(web).toMatchObject({
      runtime: "custom.debian12",
      vpcConfig: {
        vpcId: db.VPCId,
        vSwitchIds: [db.VSwitchId],
        securityGroupId: expect.any(String),
      },
      environmentVariables: {
        DATABASE_SSL: "true",
        NODE_EXTRA_CA_CERTS: "/code/certs/aliyun-rds-ca.pem",
        DATABASE_URL: expect.stringContaining("@" + db.DBInstanceId + ".internal:5432/app_db"),
        S3_REGION: "cn-hongkong",
        S3_ENDPOINT: expect.stringMatching(/\.oss-cn-hongkong-internal\.aliyuncs\.com$/),
        S3_PUBLIC_ENDPOINT: expect.stringMatching(/\.oss-cn-hongkong\.aliyuncs\.com$/),
        S3_BUCKET: expect.any(String),
        APP_SECRET: secret,
        CRON_SECRET: secret,
      },
    });
    expect(web?.environmentVariables).not.toHaveProperty("CRON_JOBS_ENABLED");
    const worker = [...cloud.fc.values()].find((r) => String(r.functionName).includes("-timers-"));
    expect(worker?.environmentVariables).toMatchObject({
      CRON_JOBS_ENABLED: "true",
      CRON_SECRET: secret,
    });
    const timers = [...cloud.fc.values()].filter((r) => r.triggerType === "timer");
    expect(timers.map((t) => JSON.parse(String(t.triggerConfig)).payload).toSorted()).toEqual(
      schedules.map(([job]) => "/api/cron/" + job).toSorted(),
    );
    expect([...cloud.dns.values()]).toMatchObject([
      { RR: "staging.app", Value: "123456.cn-hongkong.fc.aliyuncs.com" },
    ]);
    const state = cloud.buckets.get("alchemy-state-123456-cn-hongkong");
    expect([...(state?.objects.values() ?? [])].join("")).toContain("__sealed__");
    expect([...(state?.objects.values() ?? [])].join("")).not.toContain(secret);
    vi.stubEnv("ALCHEMY_STATE_PASSPHRASE", randomUUID());
    await expect(run("deploy")).rejects.toThrow();
    vi.stubEnv("ALCHEMY_STATE_PASSPHRASE", secret);
    expect((await run("deploy")).noop).toBe(12);
    vi.stubEnv("RDS_DELETION_PROTECTION", "false");
    expect((await run("deploy")).update).toBeGreaterThan(0);
    await run("destroy");
    expect(cloud.net.size + cloud.fc.size + cloud.db.size + cloud.dns.size).toBe(0);
    expect(cloud.buckets.size).toBe(1);
  } finally {
    cloud.close();
    vi.unstubAllEnvs();
  }
}, 30000);
