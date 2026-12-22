// Signing, packing and failures of KMS, Message Service, Log Service, certificates and
// Container Registry, below their resources and bindings.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Effect, Fiber, Layer, Redacted } from "effect";
import { FetchHttpClient, HttpClient } from "effect/http";
import { TestClock } from "effect/testing";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { readLogGroup, unpackLz4, verifyMns, verifySls } from "../scripts/lib/wire.mjs";
import * as Aliyun from "../src/index.ts";
import type { Client } from "../src/Protocol/client.ts";
import { lz4Block } from "../src/Protocol/lz4.ts";
import { encodeLogGroup } from "../src/SLS/logGroup.ts";
import type { Refusal } from "./mockAlibabaCloud.ts";
import { inCloud, type World } from "./world.ts";

const { signMnsRequest, signSlsRequest } = Aliyun;
const fixture = {
  accessKeyId: "test",
  accessKeySecret: Redacted.make("fixture"),
  date: new Date("2026-01-02T03:04:05Z"),
};
const signer = { accessKeyId: "test", secret: "fixture" };
/** Run the clock at the time of the vectors, as a signature is good for minutes. */
const atFixtureTime = () => {
  beforeEach(() => void vi.useFakeTimers({ now: fixture.date, toFake: ["Date"] }));
  afterEach(() => void vi.useRealTimers());
};
const identify = (id: string) => (id === signer.accessKeyId ? signer : undefined);
const identifySession = (id: string) => identify(id) && { ...signer, token: "token" };

describe("the MNS signature, against vectors from Python hmac", () => {
  atFixtureTime();
  const host = "123456.mns.cn-hongkong.aliyuncs.com";
  const messages = "/queues/jobs/messages";
  it.each([
    [
      { method: "GET", path: messages, query: { numOfMessages: 16, waitseconds: 30 } },
      "ufrIiF2wtijax3bMNafbAUZEqCs=",
      "numOfMessages=16&waitseconds=30",
    ],
    // A receipt handle is signed and sent as it is, without percent encoding.
    [
      { method: "DELETE", path: messages, query: { ReceiptHandle: "1-a+b/c==" } },
      "KW0dyQnt5gWkm/+irNHdSXM3BIc=",
      "ReceiptHandle=1-a+b/c==",
    ],
    [
      {
        method: "PUT",
        path: "/queues/jobs",
        query: { metaoverride: true },
        headers: { "Content-Type": "text/xml" },
        body: "<Queue/>",
      },
      "qg1RzjG9wWhD67xfF6bNyTsTmpI=",
      "metaoverride=true",
    ],
  ] as const)("signs %o", (request, signature, search) => {
    const signed = signMnsRequest({ ...fixture, host, ...request });
    expect(signed).toMatchObject({ signature, query: search });
    expect(signed.headers).toMatchObject({
      authorization: "MNS test:" + signature,
      date: "Fri, 02 Jan 2026 03:04:05 GMT",
      "x-mns-version": "2015-06-06",
    });
    const body = Buffer.from("body" in request ? request.body : "");
    const wire = { method: request.method, host, path: request.path, search, body };
    expect(verifyMns({ ...wire, headers: signed.headers }, identify)).toEqual({ signer });
  });
  it("sends a session token, which the signature does not cover", () => {
    const request = { ...fixture, host, method: "GET", path: messages } as const;
    const plain = signMnsRequest(request);
    const session = signMnsRequest({ ...request, securityToken: Redacted.make("token") });
    expect(session.headers["security-token"]).toBe("token");
    expect(plain.headers).not.toHaveProperty("security-token");
    expect(session.signature).toBe(plain.signature);
    const wire = { method: "GET", host, path: messages, search: "", body: Buffer.alloc(0) };
    expect(verifyMns({ ...wire, headers: plain.headers }, identifySession)).toHaveProperty("error");
    expect(verifyMns({ ...wire, headers: session.headers }, identifySession)).not.toHaveProperty(
      "error",
    );
  });
  it("refuses a query that another reader could split elsewhere", () => {
    for (const ReceiptHandle of ["a&b=c", "a b", "a#b", "a%20b"])
      expect(() =>
        signMnsRequest({
          ...fixture,
          host,
          method: "DELETE",
          path: messages,
          query: { ReceiptHandle },
        }),
      ).toThrow("Invalid MNS query");
  });
});

describe("the SLS signature, against vectors from Python hmac", () => {
  atFixtureTime();
  const host = "shop.cn-hongkong.log.aliyuncs.com";
  it("covers the body, its size before packing, and the session token", () => {
    const signed = signSlsRequest({
      ...fixture,
      securityToken: Redacted.make("token"),
      host,
      method: "POST",
      path: "/logstores/app/shards/lb",
      headers: { "Content-Type": "application/json", "x-log-compresstype": "lz4" },
      body: '{"a":1}',
      rawSize: 50,
    });
    expect(signed.headers).toMatchObject({
      authorization: "LOG test:CEl24ZbFfWaBdOrwQYsARvniu+k=",
      "content-md5": "BB6CB5C68DF4652941CAF652A366F2D8",
      "x-log-bodyrawsize": "50",
      "x-log-apiversion": "0.6.0",
      "x-log-signaturemethod": "hmac-sha1",
      "x-acs-security-token": "token",
    });
  });
  it("covers the query before its percent encoding, sorted", () => {
    const signed = signSlsRequest({
      ...fixture,
      host,
      method: "GET",
      path: "/logstores",
      query: { size: 1000, offset: 0, logstoreName: "a b", none: undefined },
    });
    expect(signed.signature).toBe("pGDPd3QDbHGvR4Qp4cL+2COQlEI=");
    expect(signed.query).toBe("logstoreName=a%20b&offset=0&size=1000");
    const { headers, path, query: search } = signed;
    const wire = { method: "GET", host, path, search, headers, body: Buffer.alloc(0) };
    expect(verifySls(wire, identify)).toEqual({ signer });
    expect(verifySls({ ...wire, search: "size=1" }, identify)).toHaveProperty("error");
  });
});

describe("the packing of logs", () => {
  const unpacked = (bytes: Uint8Array) => {
    const block = lz4Block(bytes);
    expect(Buffer.from(unpackLz4(block, bytes.length)).equals(bytes)).toBe(true);
    return block.length;
  };
  it("comes out of an independent decoder as it went in", () => {
    for (let size = 0; size < 80; size++) {
      unpacked(randomBytes(size));
      unpacked(Buffer.alloc(size, "a"));
      unpacked(Buffer.alloc(size, "abcde"));
    }
    // Lengths that need one more byte, and matches at the longest distance and beyond.
    for (const size of [15, 19, 270, 274, 65_535, 65_536, 65_551]) {
      const part = randomBytes(64);
      unpacked(Buffer.concat([part, randomBytes(size), part, randomBytes(size)]));
      unpacked(Buffer.concat([part, Buffer.alloc(size), part]));
    }
  });
  it("makes what repeats smaller, and nothing much larger", () => {
    const line = '{"level":"info","message":"the same line again"}\n';
    expect(unpacked(Buffer.from(line.repeat(10_000)))).toBeLessThan(4000);
    expect(unpacked(randomBytes(100_000))).toBeLessThan(100_500);
  });
  it("encodes a log group that an independent reader understands", () => {
    const time = new Date("2026-01-02T03:04:05.999Z");
    const now = new Date("2106-01-01T00:00:00Z");
    const long = "x".repeat(300);
    const contents = { text: "鑰匙 🔑", long, "": "" };
    const request = { logs: [{ time, contents }, { contents: { a: "b" } }], tags: { pod: "1" } };
    expect(readLogGroup(encodeLogGroup({ ...request, topic: "t", source: "s" }, now))).toEqual({
      logs: [
        {
          time: 1767323045,
          contents: [
            ["text", "鑰匙 🔑"],
            ["long", long],
            ["", ""],
          ],
        },
        { time: 4291747200, contents: [["a", "b"]] },
      ],
      topic: "t",
      source: "s",
      tags: [["pod", "1"]],
    });
    expect(readLogGroup(encodeLogGroup({ logs: [] }, now))).toEqual({ logs: [], tags: [] });
  });
});

const withClient = <A, E>(
  w: World,
  program: (c: Client) => Effect.Effect<A, E>,
  credentials: Partial<Aliyun.Credentials> = {},
) =>
  Effect.runPromise(
    Effect.gen(function* () {
      return yield* program(yield* (yield* Aliyun.AliyunEnvironment)());
    }).pipe(
      Effect.provide(
        Aliyun.AliyunEnvironment.layer({ ...w.cloud.credentials, ...credentials }).pipe(
          Layer.provide(FetchHttpClient.layer),
        ),
      ),
    ),
  );
/** Something in each service to work on. */
const furnished = (test: (w: World) => Promise<void>) =>
  inCloud(async (w) => {
    const { services } = w.cloud;
    services.addKey("key");
    const queue = '<?xml version="1.0"?><Queue xmlns="http://mns.aliyuncs.com/doc/v1/"></Queue>';
    services.mns({ method: "PUT", path: "/queues/jobs", search: "", body: queue });
    const host = "cn-hongkong.log.aliyuncs.com";
    const post = { method: "POST", search: "", headers: {} };
    const body = JSON.stringify({ projectName: "shop-logs" });
    services.sls({ ...post, host, path: "/", body });
    await test(w);
  });
type Call = (c: Client, schema?: z.ZodType) => Effect.Effect<unknown, unknown>;
const unread = z.unknown();
const missing = z.object({ Missing: z.string() });
const message =
  '<?xml version="1.0"?><Message xmlns="http://mns.aliyuncs.com/doc/v1/"><MessageBody>a</MessageBody></Message>';
const certificate = {
  Name: "site",
  Cert: "-----BEGIN CERTIFICATE-----",
  Key: "-----BEGIN PRIVATE KEY-----",
};
/** A write of every service that nothing makes safe to repeat. */
const writes: [operation: string, call: Call][] = [
  ["CreateKey", (c, schema = unread) => c.rpc("kms", "CreateKey", {}, schema)],
  [
    "SendMessage",
    (c, schema = unread) =>
      c.mns("SendMessage", "POST", "/queues/jobs/messages", schema, { body: message }),
  ],
  [
    "CreateLogStore",
    (c, schema = z.object({}).loose()) =>
      c.sls("CreateLogStore", "POST", "/logstores", schema, {
        project: "shop-logs",
        json: { logstoreName: "app", ttl: 1, shardCount: 1 },
      }),
  ],
  [
    "UploadUserCertificate",
    (c, schema = unread) => c.rpc("cas", "UploadUserCertificate", certificate, schema),
  ],
  [
    "CreateNamespace",
    (c, schema = unread) =>
      c.rpc("cr", "CreateNamespace", { InstanceId: "cri-a", NamespaceName: "shop" }, schema),
  ],
];
/** A read of every service. */
const reads: [operation: string, call: Call][] = [
  ["DescribeKey", (c) => c.rpc("kms", "DescribeKey", { KeyId: "key" }, unread)],
  ["GetQueueAttributes", (c) => c.mns("GetQueueAttributes", "GET", "/queues/jobs", unread)],
  ["GetProject", (c) => c.sls("GetProject", "GET", "/", unread, { project: "shop-logs" })],
  [
    "ListUserCertificateOrder",
    (c) =>
      c.rpc(
        "cas",
        "ListUserCertificateOrder",
        { OrderType: "UPLOAD", CurrentPage: 1, ShowSize: 1 },
        unread,
      ),
  ],
  [
    "GetAuthorizationToken",
    (c) => c.rpc("cr", "GetAuthorizationToken", { InstanceId: "cri-a", ExpiresInHours: 1 }, unread),
  ],
];

describe("a write whose answer is not clear", () => {
  it.each(writes)("%s says that nobody knows whether it took effect", (operation, call) =>
    furnished(async (w) => {
      const failed = (fault: Refusal | "garbled" | "disconnect" | number) => {
        w.cloud.faults.set(operation, [fault]);
        return withClient(w, (c) => Effect.flip(call(c)));
      };
      expect(await failed("disconnect")).toMatchObject({
        code: "TransportError",
        uncertain: true,
      });
      for (const status of [500, 502, 503, 504])
        expect(await failed({ status, code: "InternalError" })).toMatchObject({
          code: "InternalError",
          status,
          uncertain: true,
        });
      expect(await failed({ status: 408, code: "RequestTimeout" })).toMatchObject({
        uncertain: true,
      });
      for (const status of [408, 500, 503])
        expect(await failed({ status, code: "Throttling" })).toMatchObject({
          _tag: "AliyunThrottledError",
          status,
          uncertain: true,
        });
      for (const status of [400, 403, 404, 409])
        expect(await failed({ status, code: "Refused" })).not.toHaveProperty("uncertain");
      // None of them was sent again.
      expect(w.count(operation)).toBe(13);
    })(),
  );
  it.each(writes)("%s says so of an answer that makes no sense", (operation, call) =>
    furnished(async (w) => {
      w.cloud.faults.set(operation, ["garbled"]);
      // The document is well formed, but lacks what it should have.
      const [garbled, incomplete] = await withClient(w, (c) =>
        Effect.all([Effect.flip(call(c, missing)), Effect.flip(call(c, missing))]),
      );
      expect(garbled).toMatchObject({ code: "MalformedResponse", uncertain: true });
      // The second attempt may find what the first one made, which is a clear answer.
      if ((incomplete as Refusal).code === "MalformedResponse")
        expect(incomplete).toMatchObject({ uncertain: true });
      else expect(incomplete).toMatchObject({ code: expect.stringMatching(/Exist|Repeat|EXIST/) });
      expect(w.count(operation)).toBe(2);
    })(),
  );
  it.each(writes)("%s says so when it stops waiting", async (operation, call) => {
    const silent = HttpClient.make(() => Effect.never);
    const credentials = { accessKeyId: "a", accessKeySecret: Redacted.make("b"), accountId: "1" };
    const error = await Effect.runPromise(
      Effect.gen(function* () {
        const c = yield* (yield* Aliyun.AliyunEnvironment)();
        const fiber = yield* Effect.forkChild(Effect.flip(call(c)));
        yield* TestClock.adjust("61 seconds");
        return yield* Fiber.join(fiber);
      }).pipe(
        Effect.provide(Aliyun.AliyunEnvironment.layer(credentials)),
        Effect.provide(Layer.succeed(HttpClient.HttpClient, silent)),
        Effect.provide(TestClock.layer()),
      ),
    );
    expect(error).toBeInstanceOf(Aliyun.AliyunTimeoutError);
    expect(error).toMatchObject({ message: operation + " timed out", uncertain: true });
  });
  it(
    "of Container Registry is told from a refusal, which has status 200 as well",
    furnished(async (w) => {
      const [, call] = writes[4];
      const failed = (code: string) => {
        w.cloud.faults.set("CreateNamespace", [{ status: 200, code }]);
        return withClient(w, (c) => Effect.flip(call(c)));
      };
      // The mock writes a refusal as Container Registry does.
      const gone = await failed("INSTANCE_NOT_EXIST");
      expect(gone).toBeInstanceOf(Aliyun.AliyunNotFoundError);
      expect(gone).not.toHaveProperty("uncertain");
      const known = await failed("NAMESPACE_ALREADY_EXIST");
      expect(known).toBeInstanceOf(Aliyun.AliyunConflictError);
      expect(known).not.toHaveProperty("uncertain");
      expect(await failed("SYSTEM_ERROR")).toMatchObject({ code: "SYSTEM_ERROR", uncertain: true });
      expect(w.cloud.services.namespaces.size).toBe(0);
    }),
  );
});

describe("a read", () => {
  it.each(reads)("%s is repeated until its answer is clear", (operation, call) =>
    furnished(async (w) => {
      w.cloud.faults.set(operation, ["disconnect", 503, { status: 500, code: "InternalError" }]);
      await withClient(w, (c) => call(c));
      expect(w.count(operation)).toBe(4);
      w.cloud.faults.set(operation, [{ status: 503, code: "Throttling" }]);
      await withClient(w, (c) => call(c));
      expect(w.count(operation)).toBe(6);
    })(),
  );
});

describe("a request that comes too fast", () => {
  it.each([
    ["DescribeKey", { status: 429, code: "Rejected.Throttling" }],
    ["GetQueueAttributes", { status: 403, code: "QpsLimitExceeded" }],
    ["GetProject", { status: 403, code: "ReadQuotaExceed" }],
    ["ListUserCertificateOrder", { status: 400, code: "Throttling.User" }],
    ["GetAuthorizationToken", { status: 400, code: "Throttling.Api" }],
  ])("%s waits and tries again", (operation, refusal) =>
    furnished(async (w) => {
      const [, call] = reads.find(([name]) => name === operation) ?? reads[0];
      w.cloud.faults.set(operation, [refusal, refusal]);
      await withClient(w, (c) => call(c));
      expect(w.count(operation)).toBe(3);
    })(),
  );
  it.each(writes)("%s tries again too, since it was refused", (operation, call) =>
    furnished(async (w) => {
      w.cloud.faults.set(operation, [{ status: 429, code: "Throttling" }]);
      await withClient(w, (c) => call(c));
      expect(w.count(operation)).toBe(2);
    })(),
  );
});

describe("a caller nobody knows", () => {
  const strangers = [
    { accessKeyId: "nobody", accountId: "123456" },
    { accessKeySecret: Redacted.make("wrong"), accountId: "123456" },
  ];
  it.each(reads)("%s is refused, and not told that the resource is gone", (_, call) =>
    furnished(async (w) => {
      for (const credentials of strangers) {
        const error = await withClient(w, (c) => Effect.flip(call(c)), credentials);
        expect(error).not.toBeInstanceOf(Aliyun.AliyunNotFoundError);
        expect(error).toMatchObject({
          code: expect.stringMatching(/InvalidAccessKeyId|SignatureDoesNotMatch/i),
        });
      }
    })(),
  );
});
