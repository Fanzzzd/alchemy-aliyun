import * as Alchemy from "alchemy";
import * as Aliyun from "alchemy-aliyun";
import { Config, Effect, Layer } from "effect";

const app = "example-app";
const region = "cn-hongkong";
const cidrBlock = "10.42.1.0/24";

export default Alchemy.Stack(
  app,
  {
    providers: Aliyun.providers(),
    state: Layer.unwrap(
      Effect.map(Alchemy.Stage, (stage) =>
        stage === "local" || stage === "dev"
          ? Alchemy.localState()
          : Aliyun.state({ region, prefix: app, autoBootstrap: true }),
      ),
    ),
    // `example-app/<stage>/RDS_PASSWORD` in Secrets Manager is what `RDS_PASSWORD` is below.
    secrets: [Aliyun.Secrets(({ stage }) => ({ prefix: `${app}/${stage}/`, region }))],
  },
  Effect.gen(function* () {
    const stage = yield* Alchemy.Stage;
    const domain = yield* Config.String("DEPLOY_DOMAIN");
    const domainName = stage === "prod" ? domain : `${stage}.${domain}`;
    const zoneId = yield* Config.String("ALIYUN_ZONE_ID").pipe(Config.withDefault("cn-hongkong-b"));
    // Deploy `false` once before you destroy the stack.
    const deletionProtection = yield* Config.Boolean("DELETION_PROTECTION").pipe(
      Config.withDefault(true),
    );

    // A private network for the databases and the functions.
    const vpc = yield* Aliyun.VPC.Vpc("Network", { region, cidrBlock: "10.42.0.0/16" });
    const vswitch = yield* Aliyun.VPC.VSwitch("Private", {
      region,
      vpcId: vpc.vpcId,
      zoneId,
      cidrBlock,
    });
    const group = yield* Aliyun.VPC.SecurityGroup("Group", {
      region,
      vpcId: vpc.vpcId,
      ingress: [],
    });
    const inNetwork = { region, vpcId: vpc.vpcId, vSwitchId: vswitch.vSwitchId, zoneId };

    const database = yield* Aliyun.RDS.ServerlessPostgres("Database", {
      ...inNetwork,
      engineVersion: "17.0",
      minCapacity: 0.5,
      maxCapacity: 2,
      autoPause: true,
      storageGb: 20,
      database: "app_db",
      username: "app_user",
      password: yield* Config.Redacted("RDS_PASSWORD"),
      securityIps: [cidrBlock],
      ssl: { enabled: true, caType: "aliyun" },
      deletionProtection,
    });
    const cache = yield* Aliyun.KVStore.Instance("Cache", {
      ...inNetwork,
      instanceClass: "redis.shard.small.2.ce",
      password: yield* Config.Redacted("REDIS_PASSWORD"),
      securityIps: [cidrBlock],
      ssl: { enabled: true },
      deletionProtection,
    });

    // The functions read these when they run, so no password is in their environment.
    const databaseUrl = yield* Aliyun.KMS.Secret("DatabaseUrl", {
      region,
      secretData: database.connectionString,
    });
    const cacheUrl = yield* Aliyun.KMS.Secret("CacheUrl", {
      region,
      secretData: cache.connectionString,
    });
    const appToken = yield* Aliyun.KMS.Secret("AppToken", {
      region,
      secretData: yield* Config.Redacted("APP_TOKEN"),
    });

    const uploads = yield* Aliyun.OSS.Bucket("Uploads", {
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

    const logs = yield* Aliyun.SLS.Project("Logs", { region });
    const store = yield* Aliyun.SLS.Logstore("FunctionLogs", {
      region,
      projectName: logs.projectName,
      ttl: 30,
    });
    yield* Aliyun.SLS.Index("FunctionLogIndex", {
      region,
      projectName: store.projectName,
      logstoreName: store.logstoreName,
      line: {},
    });

    const shared = {
      region,
      runtime: "nodejs22" as const,
      cpu: 1,
      memorySize: 1024,
      diskSize: 512,
      timeout: 60,
      internetAccess: true,
      code: {
        ossBucketName: yield* Config.String("FC_CODE_BUCKET"),
        ossObjectName: yield* Config.String("FC_CODE_KEY"),
        codeHash: yield* Config.String("FC_CODE_SHA256"),
      },
      vpcConfig: {
        vpcId: vpc.vpcId,
        vSwitchIds: [vswitch.vSwitchId],
        securityGroupId: group.securityGroupId,
      },
      logConfig: { project: store.projectName, logstore: store.logstoreName },
    };
    const bindings = Layer.mergeAll(Aliyun.OSS.bindings, Aliyun.KMS.bindings);

    // Each function gets a RAM role of its own, which may do what its bindings say and write
    // its logs. The code in functions.ts uses the same bindings.
    const web = yield* Aliyun.FC.Function(
      "Web",
      Effect.gen(function* () {
        yield* Aliyun.OSS.PresignGetObject(uploads);
        yield* Aliyun.OSS.PresignPutObject(uploads);
        for (const secret of [databaseUrl, cacheUrl, appToken])
          yield* Aliyun.KMS.GetSecretValue(secret);
        return {
          ...shared,
          handler: "functions.web",
          instanceConcurrency: 16,
          environmentVariables: {
            UPLOADS_BUCKET: uploads.bucketName,
            DATABASE_URL_SECRET: databaseUrl.secretName,
            CACHE_URL_SECRET: cacheUrl.secretName,
            APP_TOKEN_SECRET: appToken.secretName,
            // The root certificates of RDS and Tair, which are part of the code.
            NODE_EXTRA_CA_CERTS: "/code/certs/aliyun-ca.pem",
          },
        };
      }).pipe(Effect.provide(bindings)),
    );
    const inspect = yield* Aliyun.FC.Function(
      "Inspect",
      Effect.gen(function* () {
        yield* Aliyun.OSS.GetObject(uploads);
        return {
          ...shared,
          handler: "functions.inspect",
          environmentVariables: { UPLOADS_BUCKET: uploads.bucketName },
        };
      }).pipe(Effect.provide(bindings)),
    );
    const cleanUp = yield* Aliyun.FC.Function(
      "CleanUp",
      Effect.gen(function* () {
        yield* Aliyun.OSS.ListObjectsV2(uploads);
        yield* Aliyun.OSS.DeleteObjects(uploads);
        return {
          ...shared,
          handler: "functions.cleanUp",
          environmentVariables: { UPLOADS_BUCKET: uploads.bucketName, KEEP_DAYS: "30" },
        };
      }).pipe(Effect.provide(bindings)),
    );

    // What calls them: a request, a new object and a schedule.
    yield* Aliyun.FC.Trigger("Http", {
      region,
      functionName: web.functionName,
      triggerType: "http",
      authType: "anonymous",
      methods: ["GET", "POST"],
      disableURLInternet: true,
    });
    yield* Aliyun.OSS.BucketEventSource("NewUploads", {
      bucket: uploads,
      function: inspect,
      events: ["oss:ObjectCreated:*"],
      prefix: "uploads/",
    });
    yield* Aliyun.FC.Trigger("Nightly", {
      region,
      functionName: cleanUp.functionName,
      triggerType: "timer",
      cronExpression: "0 15 2 * * *",
      enable: true,
    });

    // Function Compute takes a domain only when its CNAME is there.
    const record = yield* Aliyun.DNS.Record("Dns", {
      region,
      name: domainName,
      type: "CNAME",
      value: web.cnameTarget,
      ttl: 600,
    });
    const certificate = yield* Aliyun.CAS.Certificate("Certificate", {
      certificate: yield* Config.String("TLS_CERTIFICATE"),
      privateKey: yield* Config.Redacted("TLS_PRIVATE_KEY"),
    });
    const site = yield* Aliyun.FC.CustomDomain("Domain", {
      region,
      domainName: record.name,
      protocol: "HTTP,HTTPS",
      certConfig: certificate,
      routeConfig: {
        routes: [{ path: "/*", functionName: web.functionName, qualifier: "LATEST" }],
      },
    });

    return {
      domainName: site.domainName,
      uploadsBucket: uploads.bucketName,
      databaseHost: database.vpcHost,
      cacheHost: cache.host,
      logProject: logs.projectName,
    };
  }),
);
