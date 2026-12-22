// Packs the real npm tarball via `pnpm pack`, verifies its file list contains
// only published artifacts, and exercises both Node ESM runtime imports and
// TypeScript typechecking (NodeNext + Bundler) in an isolated temp consumer.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const pnpmCli = process.env.npm_execpath;
function runPnpm(args, cwd) {
  if (pnpmCli && /\.[cm]?js$/i.test(pnpmCli)) {
    return run(process.execPath, [pnpmCli, ...args], cwd);
  }
  return run(pnpmCli || "pnpm", args, cwd);
}

function run(cmd, args, cwd) {
  const result = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    stdio: "pipe",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.stderr.write(result.stdout);
    process.stderr.write(result.stderr);
    throw new Error(`Command failed (${result.status}): ${cmd} ${args.join(" ")}`);
  }
  return result.stdout;
}

const scratch = mkdtempSync(join(tmpdir(), "alchemy-aliyun-tarball-"));
try {
  runPnpm(["pack", "--pack-destination", scratch], repoRoot);
  const tarballs = readdirSync(scratch).filter((f) => f.endsWith(".tgz"));
  if (tarballs.length !== 1) {
    throw new Error(`Expected 1 tarball, found ${tarballs.length}`);
  }
  const tarball = join(scratch, tarballs[0]);

  const entries = run("tar", ["-tzf", tarball], scratch).trim().split("\n").filter(Boolean);
  const forbidden = entries.filter(
    (entry) =>
      entry.startsWith("package/src/") ||
      entry.startsWith("package/test/") ||
      entry.startsWith("package/examples/") ||
      entry.startsWith("package/scripts/") ||
      entry.endsWith(".test.js") ||
      entry.endsWith(".test.d.ts"),
  );
  if (forbidden.length > 0) {
    throw new Error(`Tarball includes unexpected files:\n  ${forbidden.join("\n  ")}`);
  }

  const consumer = join(scratch, "consumer");
  const consumerNodeModules = join(consumer, "node_modules");
  const pkgDir = join(consumerNodeModules, "alchemy-aliyun");
  mkdirSync(pkgDir, { recursive: true });
  run("tar", ["-xzf", tarball, "-C", pkgDir, "--strip-components=1"], scratch);

  // Every shipped source map must either embed sourcesContent or point to a
  // source file actually included in the unpacked tarball (no dangling ../src).
  for (const entry of entries) {
    if (!entry.endsWith(".map")) continue;
    const rel = entry.replace(/^package\//, "");
    const mapPath = join(pkgDir, rel);
    const map = JSON.parse(readFileSync(mapPath, "utf8"));
    const sources = Array.isArray(map.sources) ? map.sources : [];
    const contents = Array.isArray(map.sourcesContent) ? map.sourcesContent : [];
    const hasEmbeddedSources =
      sources.length > 0 &&
      contents.length === sources.length &&
      contents.every((c) => typeof c === "string" && c.length > 0);
    if (!hasEmbeddedSources) {
      const missing = sources.filter((src) => !existsSync(resolve(dirname(mapPath), src)));
      if (missing.length > 0) {
        throw new Error(
          `Dangling source map ${rel} references excluded file(s): ${missing.join(", ")}`,
        );
      }
    }
  }

  // Link direct runtime and peer dependencies from the workspace store so the
  // check runs offline without network access while exercising the real tarball.
  for (const dep of ["alchemy", "effect", "fast-xml-parser", "zod", "@types"]) {
    symlinkSync(join(repoRoot, "node_modules", dep), join(consumerNodeModules, dep), "dir");
  }

  writeFileSync(
    join(consumer, "package.json"),
    JSON.stringify({ name: "consumer-smoke", private: true, type: "module" }),
  );

  const consumerSource = `import * as Alchemy from "alchemy";
import * as Aliyun from "alchemy-aliyun";
import * as FC from "alchemy-aliyun/FC";
import * as DNS from "alchemy-aliyun/DNS";
import * as VPC from "alchemy-aliyun/VPC";
import * as OSS from "alchemy-aliyun/OSS";
import * as RDS from "alchemy-aliyun/RDS";
import * as StateStore from "alchemy-aliyun/StateStore";
import * as Protocol from "alchemy-aliyun/Protocol";
import * as Alchemist from "alchemy-aliyun/Alchemist";
import * as Arn from "alchemy-aliyun/Arn";
import * as Bindings from "alchemy-aliyun/Bindings";
import * as RAM from "alchemy-aliyun/RAM";
import * as KVStore from "alchemy-aliyun/KVStore";
import * as KMS from "alchemy-aliyun/KMS";
import * as MNS from "alchemy-aliyun/MNS";
import * as SLS from "alchemy-aliyun/SLS";
import * as CAS from "alchemy-aliyun/CAS";
import * as CR from "alchemy-aliyun/CR";
import manifest from "alchemy-aliyun/package.json" with { type: "json" };
import { Effect, Layer, Redacted } from "effect";

export const stack = Alchemy.Stack(
  "smoke",
  {
    providers: Aliyun.providers(),
    state: StateStore.state({ autoBootstrap: false }),
    secrets: [Aliyun.Secrets(({ stage }) => ({ prefix: "smoke/" + stage + "/" }))],
  },
  Effect.gen(function* () {
    const bucket = yield* OSS.Bucket("Bucket", { region: "cn-hongkong" });
    const role = yield* RAM.Role("Role", { trustService: "fc.aliyuncs.com" });
    const secret = yield* KMS.Secret("Secret", { secretData: Redacted.make("smoke") });
    const queue = yield* MNS.Queue("Queue", {});
    const project = yield* SLS.Project("Logs", {});
    const store = yield* SLS.Logstore("Store", { projectName: project.projectName });
    const vpc = yield* VPC.Vpc("Network", { cidrBlock: "10.0.0.0/16" });
    const zoneId = "cn-hongkong-b";
    const vswitch = yield* VPC.VSwitch("Private", {
      vpcId: vpc.vpcId,
      zoneId,
      cidrBlock: "10.0.1.0/24",
    });
    const eip = yield* VPC.Eip("Address", { bandwidth: 5 });
    const gateway = yield* VPC.NatGateway("Nat", {
      vpcId: vpc.vpcId,
      vSwitchId: vswitch.vSwitchId,
      allocationIds: [eip.allocationId],
    });
    yield* VPC.SnatEntry("Egress", {
      snatTableId: gateway.snatTableId,
      sourceVSwitchId: vswitch.vSwitchId,
      snatIps: [eip.ipAddress],
    });
    const cache = yield* KVStore.Instance("Cache", {
      vpcId: vpc.vpcId,
      vSwitchId: vswitch.vSwitchId,
      zoneId,
      instanceClass: "redis.shard.small.2.ce",
      password: Redacted.make("Smoke-test-1"),
      securityIps: ["10.0.1.0/24"],
    });
    const zone = yield* DNS.Domain("Zone", { domainName: "example.com" });
    const app = yield* FC.Function(
      "App",
      Effect.gen(function* () {
        yield* OSS.GetObject(bucket);
        yield* KMS.GetSecretValue(secret);
        yield* MNS.SendMessage(queue, { internal: true });
        yield* SLS.PutLogs(store);
        yield* DNS.DescribeDomainRecords(zone);
        yield* DNS.AddDomainRecord(zone);
        yield* CR.GetAuthorizationToken({ instanceId: "cri-smoke" });
        return {
          runtime: "nodejs22" as const,
          handler: "index.handler",
          code: { zipFile: "" },
          ramRole: role,
          logConfig: { project: store.projectName, logstore: store.logstoreName },
        };
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            OSS.GetObjectHttp,
            DNS.bindings,
            KMS.bindings,
            MNS.bindings,
            SLS.bindings,
            CR.bindings,
          ),
        ),
      ),
    );
    yield* OSS.BucketEventSource("Events", { bucket, function: app, prefix: "in/" });
    return { bucket: bucket.bucketName, app: app.arn, cache: cache.host };
  }),
);

// Code inside the function: the layers and the environment are all it needs.
export const handler = Effect.gen(function* () {
  const get = yield* OSS.GetObject({ bucketName: "smoke" });
  const { body } = yield* get({ key: "a" }).pipe(
    Effect.catchTag("AliyunNotFoundError", () => Effect.succeed({ body: new Uint8Array() })),
  );
  return body.byteLength;
}).pipe(Effect.provide(OSS.GetObjectHttp));
export const status: Effect.Effect<number, Aliyun.AliyunError> = handler;

if (manifest.name !== "alchemy-aliyun") throw new Error("Unexpected name");
if (FC.Function !== Aliyun.FC.Function) throw new Error("FC mismatch");
if (DNS.Record !== Aliyun.DNS.Record) throw new Error("DNS mismatch");
if (VPC.Vpc !== Aliyun.VPC.Vpc) throw new Error("VPC mismatch");
if (KVStore.Instance !== Aliyun.KVStore.Instance) throw new Error("KVStore mismatch");
if (OSS.Bucket !== Aliyun.OSS.Bucket) throw new Error("OSS mismatch");
if (RDS.ServerlessPostgres !== Aliyun.RDS.ServerlessPostgres) {
  throw new Error("RDS mismatch");
}
if (RAM.Role !== Aliyun.RAM.Role) throw new Error("RAM mismatch");
if (CAS.Certificate !== Aliyun.CAS.Certificate) throw new Error("CAS mismatch");
if (Arn.ossArn !== Aliyun.Arn.ossArn) throw new Error("Arn mismatch");
if (Bindings.Bind !== Aliyun.AliyunBindings.Bind) throw new Error("Bindings mismatch");
if (Alchemist.stateLifecycle !== Aliyun.Alchemist.stateLifecycle) {
  throw new Error("Alchemist mismatch");
}
if (Protocol.signAcs3Request !== Aliyun.signAcs3Request) {
  throw new Error("ACS3 signer mismatch");
}
if (Protocol.signOss4Request !== Aliyun.signOss4Request) {
  throw new Error("OSS4 signer mismatch");
}
`;
  writeFileSync(join(consumer, "index.ts"), consumerSource);

  const tscBin = join(repoRoot, "node_modules", ".bin", "tsc");
  for (const mode of ["NodeNext", "Bundler"]) {
    const tsconfig = {
      compilerOptions: {
        target: "ES2024",
        module: mode === "NodeNext" ? "NodeNext" : "ESNext",
        moduleResolution: mode,
        strict: true,
        skipLibCheck: true,
        types: ["node"],
        noEmit: true,
      },
      include: ["index.ts"],
    };
    const cfgPath = join(consumer, `tsconfig.${mode.toLowerCase()}.json`);
    writeFileSync(cfgPath, JSON.stringify(tsconfig, null, 2));
    run(tscBin, ["-p", cfgPath], consumer);
  }

  writeFileSync(
    join(consumer, "runtime.mjs"),
    `import * as Aliyun from "alchemy-aliyun";
import * as FC from "alchemy-aliyun/FC";
import * as DNS from "alchemy-aliyun/DNS";
import * as VPC from "alchemy-aliyun/VPC";
import * as OSS from "alchemy-aliyun/OSS";
import * as RDS from "alchemy-aliyun/RDS";
import * as StateStore from "alchemy-aliyun/StateStore";
import * as Protocol from "alchemy-aliyun/Protocol";
import * as Alchemist from "alchemy-aliyun/Alchemist";
import * as Arn from "alchemy-aliyun/Arn";
import * as Bindings from "alchemy-aliyun/Bindings";
import * as RAM from "alchemy-aliyun/RAM";
import * as KVStore from "alchemy-aliyun/KVStore";
import * as KMS from "alchemy-aliyun/KMS";
import * as MNS from "alchemy-aliyun/MNS";
import * as SLS from "alchemy-aliyun/SLS";
import * as CAS from "alchemy-aliyun/CAS";
import * as CR from "alchemy-aliyun/CR";
import manifest from "alchemy-aliyun/package.json" with { type: "json" };

const assertions = [
  manifest.name === "alchemy-aliyun",
  FC.Function === Aliyun.FC.Function,
  DNS.Record === Aliyun.DNS.Record,
  DNS.Domain === Aliyun.DNS.Domain,
  DNS.bindings === Aliyun.DNS.bindings,
  VPC.Vpc === Aliyun.VPC.Vpc,
  VPC.NatGateway === Aliyun.VPC.NatGateway,
  KVStore.Instance === Aliyun.KVStore.Instance,
  OSS.BucketEventSource === Aliyun.OSS.BucketEventSource,
  OSS.Bucket === Aliyun.OSS.Bucket,
  OSS.GetObject === Aliyun.OSS.GetObject,
  OSS.bindings === Aliyun.OSS.bindings,
  RAM.Role === Aliyun.RAM.Role,
  KMS.Secret === Aliyun.KMS.Secret,
  KMS.bindings === Aliyun.KMS.bindings,
  MNS.Queue === Aliyun.MNS.Queue,
  SLS.Logstore === Aliyun.SLS.Logstore,
  CAS.Certificate === Aliyun.CAS.Certificate,
  CR.Repository === Aliyun.CR.Repository,
  Aliyun.Secrets({ prefix: "smoke/" }) instanceof Aliyun.AliyunSecretsProvider,
  Arn.ossArn === Aliyun.Arn.ossArn,
  Bindings.Bind === Aliyun.AliyunBindings.Bind,
  Alchemist.stateLifecycle === Aliyun.Alchemist.stateLifecycle,
  RDS.ServerlessPostgres === Aliyun.RDS.ServerlessPostgres,
  StateStore.state === Aliyun.state,
  Protocol.signAcs3Request === Aliyun.signAcs3Request,
  Protocol.signOss4Request === Aliyun.signOss4Request,
  Protocol.signMnsRequest === Aliyun.signMnsRequest,
  Protocol.signSlsRequest === Aliyun.signSlsRequest,
];
if (!assertions.every(Boolean)) {
  throw new Error("Runtime tarball export assertions failed");
}
console.log("tarball-consumer: runtime + NodeNext + Bundler checks passed (" + ${entries.length} + " packed files)");
`,
  );
  process.stdout.write(run(process.execPath, ["runtime.mjs"], consumer));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
