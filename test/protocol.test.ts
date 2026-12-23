import { it, expect } from "vitest";
import * as Alchemy from "alchemy";
import * as Alchemist from "alchemy/Alchemist";
import * as Output from "alchemy/Output";
import * as DNS from "alchemy/DNS/Adapter";
import { Effect, Fiber, Layer, Redacted } from "effect";
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http";
import { TestClock } from "effect/testing";
import { z } from "zod";
import * as Aliyun from "../src/index.ts";
import { replacement } from "../src/Lifecycle.ts";
import { mockAlibabaCloud } from "./mockAlibabaCloud.ts";

const withCloud = async (
  test: (cloud: Awaited<ReturnType<typeof mockAlibabaCloud>>) => Promise<void>,
) => {
  const cloud = await mockAlibabaCloud();
  try {
    await test(cloud);
  } finally {
    cloud.close();
  }
};
const run = <A, E>(
  effect: Effect.Effect<A, E, Alchemist.Services | import("effect/Scope").Scope>,
) => Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(Alchemist.layer())));

it("compares only resolved identity fields and recognizes the default region", () =>
  withCloud(async (cloud) => {
    const old = { functionName: "example", region: "cn-hongkong" };
    const diff = (
      news: import("alchemy/Input").Input<{
        functionName: string;
        region?: string;
      }>,
    ) =>
      Effect.runPromise(
        Aliyun.AliyunEnvironment.pipe(
          Effect.flatMap((client) =>
            replacement<{ functionName: string; region?: string }>({ client, olds: old, news }, [
              "functionName",
            ]),
          ),
          Effect.provide(Aliyun.AliyunEnvironment.layer(cloud.credentials)),
          Effect.provide(FetchHttpClient.layer),
        ),
      );
    expect(await diff({ functionName: "example" })).toBeUndefined();
    expect(await diff({ functionName: Output.literal("unresolved") })).toBeUndefined();
    expect(
      await diff({
        functionName: Output.literal("future"),
        region: "cn-shanghai",
      }),
    ).toEqual({ action: "replace" });
    expect(await diff({ functionName: "renamed" })).toEqual({
      action: "replace",
    });
  }));
it.each(["", "   "])("compares an explicit blank region %j without credentials", async (region) => {
  expect(
    await Effect.runPromise(
      Aliyun.AliyunEnvironment.pipe(
        Effect.flatMap((client) =>
          replacement({ client, olds: { region: "cn-shanghai" }, news: { region } }, []),
        ),
        Effect.provide(
          Aliyun.AliyunEnvironment.layer({
            accessKeyId: "",
            accessKeySecret: Redacted.make(""),
          }),
        ),
        Effect.provide(FetchHttpClient.layer),
      ),
    ),
  ).toEqual({ action: "replace" });
});

it("uses the Region service for credential-free identity comparisons", async () => {
  const diff = Aliyun.AliyunEnvironment.pipe(
    Effect.flatMap((client) =>
      replacement({ client, olds: { region: "cn-shanghai" }, news: { region: "   " } }, []),
    ),
    Effect.provide(
      Aliyun.AliyunEnvironment.layer({
        accessKeyId: "",
        accessKeySecret: Redacted.make(""),
      }),
    ),
    Effect.provide(Aliyun.region(" cn-shanghai ")),
    Effect.provide(FetchHttpClient.layer),
  );
  expect(await Effect.runPromise(diff)).toBeUndefined();
});

it.each(["", "   "])("converges after applying a blank region %j", (region) =>
  withCloud(async (cloud) => {
    const state = Alchemy.inMemoryState();
    const plan = (ambient: string, requested?: string) =>
      Alchemist.plan({
        stack: Alchemy.Stack(
          "BlankRegion",
          {
            providers: Aliyun.providers({
              ...cloud.credentials,
              region: ambient,
            }),
            state,
          },
          Effect.gen(function* () {
            const vpc = yield* Aliyun.VPC.Vpc("Vpc", {
              cidrBlock: "10.0.0.0/16",
              region: requested,
            });
            return { region: vpc.region };
          }),
        ),
        stage: "test",
        operation: "deploy",
      });
    const home = "cn-hongkong";
    expect(await run(plan(home, region).pipe(Effect.flatMap(Alchemist.apply)))).toEqual({
      region: home,
    });
    expect((await run(plan(home, region))).summary.noop).toBe(1);
    expect((await run(plan(home))).summary.noop).toBe(1);
    expect((await run(plan("cn-shanghai", region))).summary.replace).toBe(1);
  }),
);
it("plans replacements from the recorded region and the current environment", () =>
  withCloud(async (cloud) => {
    cloud.settings.vpcRegion = "cn-shanghai";
    const state = Alchemy.inMemoryState();
    const stack = (ambient: string, region?: string) =>
      Alchemy.Stack(
        "Region",
        {
          providers: Aliyun.providers({
            ...cloud.credentials,
            region: ambient,
          }),
          state,
        },
        Effect.gen(function* () {
          const vpc = yield* Aliyun.VPC.Vpc("Vpc", {
            cidrBlock: "10.0.0.0/16",
            region,
          });
          return { region: vpc.region };
        }),
      );
    const plan = (ambient: string, region?: string) =>
      Alchemist.plan({
        stack: stack(ambient, region),
        stage: "test",
        operation: "deploy",
      });
    expect(await run(plan("cn-shanghai").pipe(Effect.flatMap(Alchemist.apply)))).toEqual({
      region: "cn-shanghai",
    });
    expect((await run(plan("cn-shanghai", "cn-hongkong"))).summary.replace).toBe(1);
    expect((await run(plan("cn-shanghai", "cn-shanghai"))).summary.replace).toBe(0);
    expect((await run(plan("cn-hongkong"))).summary.replace).toBe(1);
    expect((await run(plan("cn-hongkong", "cn-shanghai"))).summary.replace).toBe(0);
  }));
const standard = {
  storageClass: "Standard",
  redundancyType: "LRS",
} satisfies Aliyun.OSS.BucketProps;
it.each([
  { before: {}, after: standard, action: "noop" },
  { before: standard, after: {}, action: "noop" },
  { before: { storageClass: "IA" }, after: {}, action: "replace" },
  { before: { redundancyType: "ZRS" }, after: {}, action: "replace" },
  {
    before: standard,
    after: { tags: { project: "example" } },
    action: "update",
  },
] satisfies Array<{
  before: Aliyun.OSS.BucketProps;
  after: Aliyun.OSS.BucketProps;
  action: "noop" | "update" | "replace";
}>)("plans $action when OSS defaults change from $before to $after", ({ before, after, action }) =>
  withCloud(async (cloud) => {
    const state = Alchemy.inMemoryState();
    const plan = (props: Aliyun.OSS.BucketProps) =>
      Alchemist.plan({
        stack: Alchemy.Stack(
          "Storage",
          { providers: Aliyun.providers(cloud.credentials), state },
          Aliyun.OSS.Bucket("Bucket", props).pipe(Effect.asVoid),
        ),
        stage: "test",
        operation: "deploy",
      });
    await run(plan(before).pipe(Effect.flatMap(Alchemist.apply)));
    expect((await run(plan(after))).summary[action]).toBe(1);
  }),
);

it("normalizes optional credentials for explicit clients", () =>
  withCloud(async (cloud) => {
    const blank = {
      ...cloud.credentials,
      accessKeyId: "  " + cloud.credentials.accessKeyId + "\n",
      accessKeySecret: Redacted.make(
        "\t" + Redacted.value(cloud.credentials.accessKeySecret) + "\r\n",
      ),
      accountId: " ",
      region: "  ",
      securityToken: Redacted.make(" "),
      endpointOverride: " ",
    };
    const normalized = Aliyun.normalizeCredentials(blank);
    expect(Redacted.value(normalized.accessKeySecret)).toBe(
      Redacted.value(cloud.credentials.accessKeySecret),
    );
    expect(normalized).toMatchObject({
      accessKeyId: cloud.credentials.accessKeyId,
      accountId: undefined,
      region: "cn-hongkong",
      securityToken: undefined,
      endpointOverride: undefined,
    });
    await Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* Aliyun.AliyunEnvironment;
        const c = yield* client("   ");
        expect(c.region).toBe("cn-hongkong");
        expect(yield* c.accountId).toBe("123456");
      }).pipe(
        Effect.provide(
          Aliyun.AliyunEnvironment.layer({
            ...blank,
            endpointOverride: " " + cloud.credentials.endpointOverride + " ",
          }),
        ),
        Effect.provide(FetchHttpClient.layer),
      ),
    );
  }));

it("only retries ambiguous server errors for idempotent requests", () =>
  withCloud(async (cloud) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const c = yield* (yield* Aliyun.AliyunEnvironment)();
        expect(Aliyun.endpointHost.alidns()).toBe("alidns.aliyuncs.com");
        cloud.faults.set("DescribeDomains", [503]);
        const domains = yield* c.rpc(
          "alidns",
          "DescribeDomains",
          {},
          z.object({ TotalCount: z.number() }),
        );
        expect(domains.TotalCount).toBe(2);
        expect(cloud.actions.filter((action) => action === "DescribeDomains")).toHaveLength(2);
        cloud.faults.set("GetCallerIdentity", [502]);
        expect(yield* c.accountId).toBe("123456");
        expect(cloud.actions.filter((action) => action === "GetCallerIdentity")).toHaveLength(2);
        for (const status of [500, 504, 503]) {
          cloud.faults.set("AddDomainRecord", [
            {
              status,
              code: status === 503 ? "ServiceUnavailable" : "InternalError",
            },
          ]);
          const failure = yield* Effect.flip(
            c.rpc("alidns", "AddDomainRecord", { DomainName: "example.test" }, z.unknown()),
          );
          expect(failure).toMatchObject({ status });
        }
        expect(cloud.actions.filter((a) => a === "AddDomainRecord")).toHaveLength(3);
        cloud.faults.set("CreateVpc", [500]);
        yield* c.rpc(
          "vpc",
          "CreateVpc",
          { RegionId: c.region, ClientToken: "idempotent" },
          z.unknown(),
        );
        expect(cloud.actions.filter((a) => a === "CreateVpc")).toHaveLength(2);
        cloud.faults.set("GetFunction", [504]);
        expect(
          yield* Effect.flip(
            c.fc("GetFunction", "GET", "/functions/missing", undefined, z.unknown()),
          ),
        ).toMatchObject({ status: 404 });
        expect(cloud.actions.filter((a) => a === "GetFunction")).toHaveLength(2);
        cloud.faults.set("UpdateFunction", [502]);
        expect(
          yield* Effect.flip(c.fc("UpdateFunction", "PUT", "/functions/missing", {}, z.unknown())),
        ).toMatchObject({ status: 404 });
        expect(cloud.actions.filter((a) => a === "UpdateFunction")).toHaveLength(2);
      }).pipe(
        Effect.provide(Aliyun.AliyunEnvironment.layer(cloud.credentials)),
        Effect.provide(FetchHttpClient.layer),
      ),
    );
  }));

it("refuses to adopt a timer as an HTTP trigger", () =>
  withCloud(async (cloud) => {
    cloud.fc.set("/2023-03-30/functions/app/triggers/task", {
      triggerName: "task",
      triggerType: "timer",
      triggerId: "timer",
      triggerConfig: "{}",
    });
    const stack = Alchemy.Stack(
      "Trigger",
      {
        providers: Aliyun.providers(cloud.credentials),
        state: Alchemy.inMemoryState(),
      },
      Aliyun.FC.Trigger("Trigger", {
        functionName: "app",
        triggerName: "task",
        triggerType: "http",
        methods: ["GET"],
        authType: "anonymous",
      }).pipe(Effect.asVoid),
    );
    await expect(
      run(
        Alchemist.plan({
          stack,
          stage: "test",
          operation: "deploy",
          adopt: true,
        }),
      ),
    ).rejects.toThrow(/Adopted FC trigger must match/);
    expect(cloud.actions).not.toContain("UpdateTrigger");
  }));

it.each([
  { before: "example.app", after: undefined },
  { before: "", after: "example.app" },
  { before: "   ", after: "EXAMPLE.APP." },
])("keeps an inferred DNS zone stable from $before to $after", ({ before, after }) =>
  withCloud(async (cloud) => {
    const state = Alchemy.inMemoryState();
    const plan = (zone?: string) =>
      Alchemist.plan({
        stack: Alchemy.Stack(
          "Zones",
          { providers: Aliyun.providers(cloud.credentials), state },
          Aliyun.DNS.Record("Entry", {
            type: "CNAME",
            zone,
            name: "web.example.app",
            value: "target.example",
          }).pipe(Effect.asVoid),
        ),
        stage: "test",
        operation: "deploy",
      });
    await run(plan(before).pipe(Effect.flatMap(Alchemist.apply)));
    expect((await run(plan(after))).summary).toMatchObject({
      noop: 1,
      update: 0,
      replace: 0,
    });
    expect((await run(plan("app"))).summary.replace).toBe(1);
  }),
);

it("plans no changes for explicit DNS defaults or an already inferred zone", () =>
  withCloud(async (cloud) => {
    const state = Alchemy.inMemoryState();
    const plan = (overrides: Partial<Aliyun.DNS.RecordProps> = {}) => {
      const stack = Alchemy.Stack(
        "DnsDefaults",
        { providers: Aliyun.providers(cloud.credentials), state },
        Effect.gen(function* () {
          yield* Aliyun.DNS.Record("Cname", {
            name: "web.example.app",
            type: "CNAME",
            value: "target.example",
            ...overrides,
          });
          yield* Aliyun.DNS.Record("Mx", {
            name: "example.app",
            type: "MX",
            value: "mail.example",
            ...overrides,
          });
        }),
      );
      return Alchemist.plan({ stack, stage: "test", operation: "deploy" });
    };
    await run(plan().pipe(Effect.flatMap(Alchemist.apply)));
    const unchanged = { noop: 2, replace: 0, update: 0 };
    expect((await run(plan())).summary).toMatchObject(unchanged);
    expect((await run(plan({ ttl: 600, line: "default", priority: 10 }))).summary).toMatchObject(
      unchanged,
    );
    expect((await run(plan({ zone: "example.app" }))).summary).toMatchObject(unchanged);
    expect((await run(plan({ zone: "EXAMPLE.APP." }))).summary).toMatchObject(unchanged);
    expect((await run(plan({ priority: 20 }))).summary).toMatchObject({
      noop: 1,
      update: 1,
      replace: 0,
    });
    expect((await run(plan({ zone: "app" }))).summary.replace).toBe(2);
    expect(cloud.actions).not.toContain("UpdateDomainRecord");
    expect(cloud.actions).not.toContain("DeleteDomainRecord");
  }));

it("treats case and trailing dots in record names, zones and CNAME values as a no-op", () =>
  withCloud(async (cloud) => {
    let upper = true;
    const stack = Alchemy.Stack(
      "Record",
      {
        providers: Aliyun.providers(cloud.credentials),
        state: Alchemy.inMemoryState(),
      },
      Effect.gen(function* () {
        yield* Aliyun.DNS.Record("Dns", {
          type: "CNAME",
          zone: upper ? "EXAMPLE.APP." : "example.app",
          name: upper ? "WEB.EXAMPLE.APP." : "web.example.app",
          value: upper ? "EXAMPLE.ORG." : "example.org",
        });
      }),
    );
    const plan = () => Alchemist.plan({ stack, stage: "test", operation: "deploy" });
    await run(plan().pipe(Effect.flatMap(Alchemist.apply)));
    upper = false;
    expect((await run(plan())).summary).toMatchObject({
      noop: 1,
      replace: 0,
      update: 0,
    });
  }));

it("revokes undeclared ingress and replaces a changed policy before authorization", () =>
  withCloud(async (cloud) => {
    const key = "sg-existing";
    cloud.net.set(key, {
      SecurityGroupId: key,
      SecurityGroupName: "existing",
      VpcId: "vpc",
    });
    const stale = {
      SourceCidrIp: "10.0.0.0/24",
      IpProtocol: "tcp",
      PortRange: "443/443",
      Policy: "Drop",
      Priority: "1",
      Direction: "ingress",
    };
    cloud.rules.set(key, [stale, { ...stale, PortRange: "22/22", Policy: "Accept" }]);
    const stack = Alchemy.Stack(
      "Group",
      {
        providers: Aliyun.providers(cloud.credentials),
        state: Alchemy.inMemoryState(),
      },
      Aliyun.VPC.SecurityGroup("Ingress", {
        adoptId: key,
        vpcId: "vpc",
        ingress: [
          {
            sourceCidrIp: stale.SourceCidrIp,
            ipProtocol: "tcp",
            portRange: stale.PortRange,
            priority: 5,
            policy: "accept",
          },
        ],
      }).pipe(Effect.asVoid),
    );
    await run(
      Alchemist.plan({
        stack,
        stage: "test",
        operation: "deploy",
        adopt: true,
      }).pipe(Effect.flatMap(Alchemist.apply)),
    );
    expect(
      cloud.actions.filter((a) => a === "RevokeSecurityGroup" || a === "AuthorizeSecurityGroup"),
    ).toEqual(["RevokeSecurityGroup", "RevokeSecurityGroup", "AuthorizeSecurityGroup"]);
    expect(cloud.rules.get(key)).toMatchObject([
      { PortRange: "443/443", Policy: "Accept", Priority: "5" },
    ]);
    cloud.rules.get(key)?.push({ ...stale, PortRange: "8080/8080" });
    await run(
      Effect.gen(function* () {
        yield* Alchemist.Drift.execute(yield* Alchemist.Drift.scan({ stack, stage: "test" }));
      }),
    );
    expect(cloud.rules.get(key)).toHaveLength(1);
  }));

it("retries 400 throttling and transport failures only for safe operations", () =>
  withCloud(async (cloud) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const c = yield* (yield* Aliyun.AliyunEnvironment)();
        cloud.faults.set("GetCallerIdentity", [{ status: 400, code: "Throttling.User" }]);
        expect(yield* c.accountId).toBe("123456");
        expect(cloud.actions).toHaveLength(2);
        cloud.faults.set("CreateVpc", ["disconnect"]);
        yield* c.rpc(
          "vpc",
          "CreateVpc",
          { RegionId: c.region, ClientToken: "once" },
          z.object({ VpcId: z.string() }),
        );
        expect(cloud.actions.filter((a) => a === "CreateVpc")).toHaveLength(2);
        cloud.faults.set("AddDomainRecord", ["disconnect"]);
        expect(
          yield* Effect.flip(
            c.rpc("alidns", "AddDomainRecord", { DomainName: "example.org" }, z.unknown()),
          ),
        ).toMatchObject({ code: "TransportError" });
        expect(cloud.actions.filter((a) => a === "AddDomainRecord")).toHaveLength(1);
        cloud.faults.set("GetFunction", ["disconnect"]);
        expect(
          yield* Effect.flip(
            c.fc("GetFunction", "GET", "/functions/missing", undefined, z.unknown()),
          ),
        ).toBeInstanceOf(Aliyun.AliyunNotFoundError);
        expect(cloud.actions.filter((a) => a === "GetFunction")).toHaveLength(2);
        expect(
          yield* Effect.flip(
            c.rpc("alidns", "DescribeDomainRecordInfo", { RecordId: "absent" }, z.unknown()),
          ),
        ).toBeInstanceOf(Aliyun.AliyunNotFoundError);
        expect(
          yield* Effect.flip(c.rpc("vpc", "DescribeSecurityGroups", {}, z.unknown())),
        ).toMatchObject({ code: "InvalidProtocol" });
      }).pipe(
        Effect.provide(Aliyun.AliyunEnvironment.layer(cloud.credentials)),
        Effect.provide(FetchHttpClient.layer),
      ),
    );
  }));
it("says when nobody knows whether a request took effect", () =>
  withCloud(async (cloud) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const c = yield* (yield* Aliyun.AliyunEnvironment)();
        type Fault = NonNullable<ReturnType<typeof cloud.faults.get>>[number];
        const failWith = (fault: Fault, schema: z.ZodType = z.unknown()) => {
          cloud.faults.set("AddDomainRecord", [fault]);
          const record = { DomainName: "example.app", RR: "www", Type: "A", Value: "192.0.2.1" };
          return Effect.flip(c.rpc("alidns", "AddDomainRecord", record, schema));
        };
        for (const [fault, code] of [
          ["garbled", "MalformedResponse"],
          ["disconnect", "TransportError"],
          [500, "ServiceUnavailable"],
          [{ status: 408, code: "RequestTimeout" }, "RequestTimeout"],
        ] as const)
          expect(yield* failWith(fault)).toMatchObject({ code, uncertain: true });
        // The answer is JSON and lacks what it should have.
        cloud.dns.clear();
        expect(yield* failWith(undefined, z.object({ Other: z.string() }))).toMatchObject({
          code: "MalformedResponse",
          status: 200,
          uncertain: true,
        });
        for (const status of [400, 403, 404, 409, 412])
          expect(yield* failWith({ status, code: "Refused" })).not.toHaveProperty("uncertain");
      }).pipe(
        Effect.provide(Aliyun.AliyunEnvironment.layer(cloud.credentials)),
        Effect.provide(FetchHttpClient.layer),
      ),
    );
  }));
it("says the same of a request that it stopped waiting for", () =>
  withCloud(async (cloud) => {
    const silent = HttpClient.make(() => Effect.never);
    const error = await Effect.runPromise(
      Effect.gen(function* () {
        const c = yield* (yield* Aliyun.AliyunEnvironment)();
        const update = c.fc("UpdateFunction", "PUT", "/functions/app", {}, z.unknown());
        const fiber = yield* Effect.forkChild(Effect.flip(update));
        yield* TestClock.adjust("61 seconds");
        return yield* Fiber.join(fiber);
      }).pipe(
        Effect.provide(
          Aliyun.AliyunEnvironment.layer({ ...cloud.credentials, accountId: "123456" }),
        ),
        Effect.provide(Layer.succeed(HttpClient.HttpClient, silent)),
        Effect.provide(TestClock.layer()),
      ),
    );
    expect(error).toBeInstanceOf(Aliyun.AliyunTimeoutError);
    expect(error).toMatchObject({ message: "UpdateFunction timed out", uncertain: true });
    expect(new Aliyun.AliyunTimeoutError({ message: "late" }).uncertain).toBe(true);
  }));
it("rejects misrouted requests, incorrect FC formats and missing DNS prerequisites", () =>
  withCloud(async (cloud) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const c = yield* (yield* Aliyun.AliyunEnvironment)();
        const request = (action: string, path: string, body: unknown) =>
          Effect.flip(c.fc(action, "POST", path, body, z.unknown()));
        expect(
          yield* request("CreateCustomDomain", "/custom-domains", {
            domainName: "missing.example.app",
          }),
        ).toMatchObject({ code: "CNameNotConfigured" });
        expect(
          yield* request("CreateFunction", "/functions", {
            functionName: "demo",
            tags: [{ key: "bad", value: "label" }],
          }),
        ).toMatchObject({ status: 400 });
        expect(
          yield* request("CreateFunction", "/functions", {
            functionName: "demo",
            tags: [],
            code: {
              ossBucketName: "bucket",
              ossObjectName: "zip",
              checksum: "a".repeat(64),
            },
          }),
        ).toMatchObject({ status: 400 });
        expect(
          yield* request("CreateTrigger", "/functions/demo/triggers", {
            triggerName: "bad",
            triggerConfig: JSON.stringify({ authType: "jwt", jwtConfig: {} }),
          }),
        ).toMatchObject({ code: "InvalidJwtConfig" });
        expect(
          yield* request("TagResources", "/tags-v2", {
            ResourceId: ["demo"],
            ResourceType: "FUNCTION",
            Tag: [],
          }),
        ).toMatchObject({ code: "InvalidResourceId" });
        expect(
          yield* Effect.flip(
            c.rpc("alidns", "DescribeDomainRecords", { SearchMode: "EXACT" }, z.unknown()),
          ),
        ).toMatchObject({ code: "InvalidParameter" });
        expect(
          yield* Effect.flip(
            c.rpc("vpc", "DescribeVpcs", { RegionId: c.region, VpcID: "vpc-1" }, z.unknown()),
          ),
        ).toMatchObject({ code: "InvalidParameter" });
        const record = {
          DomainName: "example.app",
          RR: "app",
          Type: "TXT",
          Value: "test",
          Line: "default",
          TTL: 600,
        };
        const { RecordId } = yield* c.rpc(
          "alidns",
          "AddDomainRecord",
          record,
          z.object({ RecordId: z.string() }),
        );
        expect(
          yield* Effect.flip(
            c.rpc(
              "alidns",
              "UpdateDomainRecord",
              { ...record, DomainName: undefined, RecordId },
              z.unknown(),
            ),
          ),
        ).toMatchObject({ code: "DomainRecordDuplicate" });
      }).pipe(
        Effect.provide(Aliyun.AliyunEnvironment.layer(cloud.credentials)),
        Effect.provide(FetchHttpClient.layer),
      ),
    );
  }));
it("distinguishes contention from access, signing and bucket failures without retrying 409", () =>
  withCloud(async (cloud) => {
    await Effect.runPromise(
      Effect.gen(function* () {
        const c = yield* (yield* Aliyun.AliyunEnvironment)();
        const store = Aliyun.bucketObjects(c, "state-bucket");
        const failures: [number, string][] = [
          [403, "AccessDenied"],
          [403, "SignatureDoesNotMatch"],
          [404, "NoSuchBucket"],
          [409, "FileAlreadyExists"],
        ];
        for (const [status, code] of failures) {
          cloud.faults.set("OSS", [{ status, code }]);
          const failure = yield* Effect.flip(store.write("lease", "next"));
          expect(failure.message).toContain(status === 409 ? "Another writer" : code);
        }
        expect(cloud.actions).toHaveLength(4);
      }).pipe(
        Effect.provide(Aliyun.AliyunEnvironment.layer(cloud.credentials)),
        Effect.provide(FetchHttpClient.layer),
      ),
    );
  }));
it("keeps SHA-256 local, sends only decimal CRC64, and accepts empty tagging roots", () =>
  withCloud(async (cloud) => {
    cloud.settings.emptyTagRoot = true;
    let hash = "a".repeat(64),
      crc = "18446744073709551615";
    const stack = Alchemy.Stack(
      "Code",
      {
        providers: Aliyun.providers(cloud.credentials),
        state: Alchemy.inMemoryState(),
      },
      Effect.gen(function* () {
        const bucket = yield* Aliyun.OSS.Bucket("Empty", {
          bucketName: "empty-tags",
        });
        const fn = yield* Aliyun.FC.Function("Code", {
          functionName: "code",
          runtime: "nodejs22",
          handler: "index.handler",
          code: {
            ossBucketName: bucket.bucketName,
            ossObjectName: "bundle.zip",
            codeHash: hash,
            crc64Checksum: crc,
          },
        });
        return { tags: bucket.tags, checksum: fn.codeChecksum };
      }),
    );
    const deploy = () =>
      run(
        Effect.gen(function* () {
          const plan = yield* Alchemist.plan({
            stack,
            operation: "deploy",
            stage: "test",
          });
          const output = yield* Alchemist.apply(plan);
          return { output, summary: plan.summary };
        }),
      );
    expect((await deploy()).output).toEqual({ tags: {}, checksum: "" });
    cloud.settings.emptyTagRoot = false;
    const scan = await run(Alchemist.Drift.scan({ stack, stage: "test" }));
    expect(scan.resources.find((r) => r.logicalId === "Empty")).toMatchObject({
      status: "in-sync",
      actual: { tags: {} },
    });
    expect([...cloud.fc.values()][0].code).toEqual({
      ossBucketName: "empty-tags",
      ossObjectName: "bundle.zip",
      checksum: crc,
    });
    hash = "b".repeat(64);
    expect((await deploy()).summary.update).toBe(1);
    crc = hash;
    await expect(deploy()).rejects.toThrow(/CRC-64/);
  }));
it("skips duplicate AliDNS writes after normalizing zone and CNAME and updates TTL", () =>
  withCloud(async (cloud) => {
    let ttl = 600,
      upper = true;
    const stack = Alchemy.Stack(
      "AliDNS",
      {
        providers: Aliyun.providers(cloud.credentials),
        state: Alchemy.inMemoryState(),
      },
      Effect.gen(function* () {
        const zone = upper ? "EXAMPLE.APP." : "example.app";
        const adapter = yield* DNS.resolve(Aliyun.DNS.Adapter({ zone }));
        yield* adapter.records("Records", {
          records: [
            {
              name: "app.example.app",
              type: "CNAME",
              value: upper ? "TARGET.EXAMPLE." : "target.example",
              ttl,
            },
          ],
        });
      }),
    );
    const deploy = () =>
      run(
        Alchemist.plan({ stack, stage: "test", operation: "deploy" }).pipe(
          Effect.flatMap(Alchemist.apply),
        ),
      );
    await deploy();
    upper = false;
    await deploy();
    expect(cloud.actions.filter((a) => a === "AddDomainRecord")).toHaveLength(1);
    expect(cloud.actions).not.toContain("UpdateDomainRecord");
    ttl = 1200;
    await deploy();
    expect(cloud.actions.filter((a) => a === "UpdateDomainRecord")).toHaveLength(1);
    expect([...cloud.dns.values()][0].TTL).toBe("1200");
  }));
it("reads persisted FC identifiers, normalizes JWT JSON and handles nullable route metadata", () =>
  withCloud(async (cloud) => {
    const stack = Alchemy.Stack(
      "Read",
      {
        providers: Aliyun.providers(cloud.credentials),
        state: Alchemy.inMemoryState(),
      },
      Effect.void,
    );
    const domainName = "existing.example.app";
    const functionName = "persisted";
    const jwt = { JWKS: { keys: [] } };
    const triggerConfig = JSON.stringify({
      authType: "jwt",
      authConfig: JSON.stringify(jwt),
    });
    cloud.fc.set("/2023-03-30/functions/persisted/triggers/web", {
      triggerId: "1",
      triggerName: "web",
      triggerType: "http",
      triggerConfig,
      httpTrigger: { urlInternet: null, urlIntranet: null },
      qualifier: null,
    });
    const routeConfig = {
      routes: [{ functionName, path: "/*", qualifier: null, methods: null }],
    };
    cloud.fc.set("/2023-03-30/custom-domains/" + domainName, {
      domainName,
      protocol: "HTTP",
      routeConfig,
      certConfig: null,
    });
    await run(
      Effect.gen(function* () {
        const plan = yield* Alchemist.plan({
          stack,
          stage: "test",
          operation: "deploy",
        });
        yield* Effect.gen(function* () {
          const trigger = yield* Aliyun.FC.Trigger.Provider;
          const domain = yield* Aliyun.FC.CustomDomain.Provider;
          if (!trigger.read || !domain.read) throw Error("Missing read hook");
          const common = { id: "id", fqn: "id", instanceId: "id" };
          const region = "cn-hongkong";
          const olds: Aliyun.FC.TriggerProps = {
            functionName: "",
            triggerType: "http",
            triggerName: "web",
            authType: "jwt",
            methods: ["GET"],
            jwtConfig: jwt,
          };
          const output = yield* trigger.read({
            ...common,
            olds,
            output: {
              region,
              functionName,
              triggerId: "1",
              triggerName: "web",
              triggerType: "http",
              triggerConfig,
            },
          });
          expect(output?.functionName).toBe(functionName);
          expect(output?.qualifier).toBe("LATEST");
          expect(JSON.parse(output?.triggerConfig ?? "{}")).toEqual({
            authType: "jwt",
            jwtConfig: jwt,
          });
          const oldDomain: Aliyun.FC.CustomDomainProps = {
            domainName: "",
            protocol: "HTTP",
            routeConfig,
          };
          expect(
            yield* domain.read({
              ...common,
              olds: oldDomain,
              output: {
                ...oldDomain,
                region,
                domainName,
                cnameTarget: "example",
              },
            }),
          ).toMatchObject({ domainName, routeConfig });
          const calls = cloud.actions.length;
          expect(yield* trigger.read({ ...common, olds, output: undefined })).toBeUndefined();
          expect(
            yield* domain.read({
              ...common,
              olds: oldDomain,
              output: undefined,
            }),
          ).toBeUndefined();
          expect(cloud.actions).toHaveLength(calls);
        }).pipe(
          Effect.provide(
            Aliyun.resources.pipe(Layer.provide(Aliyun.AliyunEnvironment.layer(cloud.credentials))),
          ),
          Effect.provideContext(plan.context),
        );
      }),
    );
  }));
it("retries FC 409 ConcurrentUpdateError with bounded backoff without retrying other 409 conflicts", async () => {
  const runCase = (responses: ReadonlyArray<{ status: number; body: Record<string, unknown> }>) => {
    let attempts = 0;
    const clientLayer = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((req) =>
        Effect.sync(() => {
          const reply = responses[Math.min(attempts, responses.length - 1)]!;
          attempts += 1;
          return HttpClientResponse.fromWeb(
            req,
            new Response(JSON.stringify(reply.body), {
              status: reply.status,
              headers: { "content-type": "application/json" },
            }),
          );
        }),
      ),
    );
    return Effect.runPromise(
      Effect.gen(function* () {
        const c = yield* (yield* Aliyun.AliyunEnvironment)();
        const fiber = yield* Effect.forkChild(
          Effect.result(
            c.fc(
              "CreateTrigger",
              "POST",
              "/functions/app/triggers",
              { triggerName: "http", triggerType: "http" },
              z.object({ triggerName: z.string() }),
            ),
          ),
        );
        for (let i = 0; i < 6; i++) yield* TestClock.adjust("5 seconds");
        const result = yield* Fiber.join(fiber);
        return { attempts, result };
      }).pipe(
        Effect.provide(
          Aliyun.AliyunEnvironment.layer({
            accessKeyId: "test-ak",
            accessKeySecret: Redacted.make("test-sk"),
            accountId: "123456",
            region: "cn-hongkong",
          }),
        ),
        Effect.provide(clientLayer),
        Effect.provide(TestClock.layer()),
      ),
    );
  };

  // 1. Transient 409 ConcurrentUpdateError recovers on a subsequent attempt.
  const recovered = await runCase([
    { status: 409, body: { Code: "ConcurrentUpdateError", Message: "Function is updating" } },
    { status: 409, body: { Code: "ConcurrentUpdateError", Message: "Function is updating" } },
    { status: 200, body: { triggerName: "http" } },
  ]);
  expect(recovered.attempts).toBe(3);
  expect(recovered.result._tag).toBe("Success");
  if (recovered.result._tag === "Success") {
    expect(recovered.result.success).toEqual({ triggerName: "http" });
  }

  // 2. Persistent 409 ConcurrentUpdateError exhausts 4 retries (5 attempts total) and surfaces AliyunConflictError.
  const exhausted = await runCase([
    { status: 409, body: { Code: "ConcurrentUpdateError", Message: "Function is updating" } },
  ]);
  expect(exhausted.attempts).toBe(5);
  expect(exhausted.result._tag).toBe("Failure");
  if (exhausted.result._tag === "Failure") {
    expect(exhausted.result.failure).toBeInstanceOf(Aliyun.AliyunConflictError);
    expect(exhausted.result.failure).toMatchObject({ status: 409, code: "ConcurrentUpdateError" });
  }

  // 3. Other 409 conflicts (e.g. ResourceConflict) must fail immediately with zero retries.
  const conflict = await runCase([
    { status: 409, body: { Code: "ResourceConflict", Message: "Trigger already exists" } },
  ]);
  expect(conflict.attempts).toBe(1);
  expect(conflict.result._tag).toBe("Failure");
  if (conflict.result._tag === "Failure") {
    expect(conflict.result.failure).toBeInstanceOf(Aliyun.AliyunConflictError);
    expect(conflict.result.failure).toMatchObject({ status: 409, code: "ResourceConflict" });
  }
});
