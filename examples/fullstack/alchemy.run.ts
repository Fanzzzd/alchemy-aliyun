import * as Alchemy from "alchemy";
import * as Aliyun from "alchemy-aliyun";
import { Config, Effect, Layer, Option } from "effect";

export const schedules = [
  ["hourly-sync", "0 0 * * * *"],
  ["daily-cleanup", "0 15 2 * * *"],
] as const;

const region = "cn-hongkong";
const runtime = (entry: string) => ({
  command: ["/code/bin/node"],
  args: [entry],
  port: 9000,
});

export default Alchemy.Stack(
  "example-app",
  {
    providers: Aliyun.providers(),
    state: Layer.unwrap(
      Effect.map(Alchemy.Stage, (stage) =>
        stage === "local" || stage === "dev"
          ? Alchemy.localState()
          : Aliyun.state({
              region,
              prefix: "example-app",
              autoBootstrap: true,
            }),
      ),
    ),
  },
  Effect.gen(function* () {
    const stage = yield* Alchemy.Stage;
    const zone = yield* Config.String("ALIYUN_DNS_ZONE");
    const domainName = stage === "prod" ? "app." + zone : stage + ".app." + zone;
    const zoneId = yield* Config.String("ALIYUN_ZONE_ID").pipe(Config.withDefault("cn-hongkong-b"));

    const vpc = yield* Aliyun.VPC.Vpc("Network", {
      region,
      cidrBlock: "10.42.0.0/16",
    });
    const subnet = yield* Aliyun.VPC.VSwitch("Private", {
      region,
      vpcId: vpc.vpcId,
      zoneId,
      cidrBlock: "10.42.1.0/24",
    });
    const group = yield* Aliyun.VPC.SecurityGroup("Group", {
      region,
      vpcId: vpc.vpcId,
      ingress: [],
    });

    const bucket = yield* Aliyun.OSS.Bucket("Uploads", {
      region,
      cors: [
        {
          allowedOrigins: ["https://" + domainName],
          allowedMethods: ["GET", "PUT", "HEAD"],
          allowedHeaders: ["*"],
          exposeHeaders: ["ETag"],
          maxAgeSeconds: 3600,
        },
      ],
    });

    const db = yield* Aliyun.RDS.ServerlessPostgres("Database", {
      region,
      vpcId: vpc.vpcId,
      vSwitchId: subnet.vSwitchId,
      zoneId,
      engineVersion: "17.0",
      minCapacity: 0.5,
      maxCapacity: 2,
      autoPause: true,
      storageGb: 20,
      database: "app_db",
      username: "app_user",
      password: yield* Config.Redacted("RDS_PASSWORD"),
      securityIps: ["10.42.1.0/24"],
      ssl: { enabled: true, caType: "aliyun" },
      deletionProtection: yield* Config.Boolean("RDS_DELETION_PROTECTION").pipe(
        Config.withDefault(true),
      ),
    });

    const shared = {
      region,
      handler: "server.handler",
      cpu: 1,
      memorySize: 2048,
      diskSize: 512,
      timeout: 300,
      internetAccess: true,
      role: yield* Config.String("FC_ROLE_ARN"),
      code: {
        ossBucketName: yield* Config.String("FC_CODE_BUCKET"),
        ossObjectName: yield* Config.String("FC_CODE_KEY"),
        codeHash: yield* Config.String("FC_CODE_SHA256"),
        crc64Checksum:
          Option.getOrUndefined(yield* Config.option(Config.String("FC_CODE_CRC64")))?.trim() ||
          undefined,
      },
      vpcConfig: {
        vpcId: vpc.vpcId,
        vSwitchIds: [subnet.vSwitchId],
        securityGroupId: group.securityGroupId,
      },
      environmentVariables: {
        NODE_ENV: "production",
        HOST: "0.0.0.0",
        PORT: "9000",
        DATABASE_URL: db.connectionString,
        DATABASE_SSL: "true",
        NODE_EXTRA_CA_CERTS: "/code/certs/aliyun-rds-ca.pem",
        APP_URL: "https://" + domainName,
        APP_SECRET: yield* Config.Redacted("APP_SECRET"),
        CRON_SECRET: yield* Config.Redacted("CRON_SECRET"),
        S3_BUCKET: bucket.bucketName,
        S3_ENDPOINT: bucket.s3Endpoint,
        S3_PUBLIC_ENDPOINT: bucket.publicEndpoint,
        S3_REGION: region,
        S3_ACCESS_KEY_ID: yield* Config.Redacted("OSS_ACCESS_KEY_ID"),
        S3_SECRET_ACCESS_KEY: yield* Config.Redacted("OSS_ACCESS_KEY_SECRET"),
      },
    };

    const web = yield* Aliyun.FC.Function("Web", {
      ...shared,
      runtime: "custom.debian12",
      customRuntimeConfig: runtime("server.mjs"),
      instanceConcurrency: 16,
    });
    yield* Aliyun.FC.Trigger("Http", {
      region,
      functionName: web.functionName,
      triggerType: "http",
      authType: "anonymous",
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"],
      disableURLInternet: true,
    });

    const worker = yield* Aliyun.FC.Function("Timers", {
      ...shared,
      runtime: "custom.debian12",
      customRuntimeConfig: runtime("timer.mjs"),
      instanceConcurrency: 1,
      environmentVariables: {
        ...shared.environmentVariables,
        CRON_JOBS_ENABLED: "true",
      },
    });
    for (const [job, cronExpression] of schedules) {
      yield* Aliyun.FC.Trigger(job, {
        region,
        functionName: worker.functionName,
        triggerType: "timer",
        cronExpression,
        payload: "/api/cron/" + job,
        enable: true,
      });
    }

    // Create the DNS record before the FC custom domain so CNAME verification succeeds.
    const dns = yield* Aliyun.DNS.Record("Dns", {
      region,
      zone,
      name: domainName,
      type: "CNAME",
      value: web.cnameTarget,
      ttl: 600,
    });
    const domain = yield* Aliyun.FC.CustomDomain("Domain", {
      region,
      domainName: dns.name,
      protocol: "HTTP,HTTPS",
      certConfig: {
        certName: "app-" + stage,
        certificate: yield* Config.String("FC_CERTIFICATE"),
        privateKey: yield* Config.Redacted("FC_PRIVATE_KEY"),
      },
      routeConfig: {
        routes: [
          {
            path: "/*",
            functionName: web.functionName,
            qualifier: "LATEST",
          },
        ],
      },
    });

    return {
      domainName: domain.domainName,
      databaseHost: db.vpcHost,
      uploadsBucket: bucket.bucketName,
    };
  }),
);
