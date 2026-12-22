import { describe, expect, it } from "vitest";
import { Effect, Redacted } from "effect";
import * as Aliyun from "../src/index.ts";
import { inCloud, nodeFunction, text, type Bindings, type World } from "./world.ts";

const { FC, KMS } = Aliyun;
const NAMES = ["Decrypt", "Encrypt", "GenerateDataKey", "GetSecretValue", "PutSecretValue"];
type Name = (typeof NAMES)[number];

/** Deploy two keys, two secrets and a function with the bindings that `bind` asks for. */
const deployApp = <A>(
  w: World,
  bind: (targets: {
    data: Aliyun.KMS.Key;
    password: Aliyun.KMS.Secret;
  }) => Effect.Effect<A, never, Bindings>,
) =>
  w.deploy(
    Effect.gen(function* () {
      const data = yield* KMS.Key("Data");
      const other = yield* KMS.Key("Other");
      const password = yield* KMS.Secret("Password", {
        secretName: "app/password",
        secretData: Redacted.make("one"),
      });
      // Its name starts like that of the other secret.
      yield* KMS.Secret("Token", {
        secretName: "app/password-token",
        secretData: Redacted.make("token"),
      });
      yield* FC.Function(
        "App",
        Effect.gen(function* () {
          yield* bind({ data, password });
          return { ...nodeFunction, functionName: "app" };
        }).pipe(Effect.provide(KMS.bindings)) as never,
      );
      return { data: data.keyId, other: other.keyId };
    }),
  );
/** Every operation on one key and one secret. */
const attemptsOn = async (w: World, keyId: string, secretName: string) => {
  const { ciphertextBlob } = await w.runWith(
    w.accountEnvironment,
    Effect.flatMap(KMS.Encrypt({ keyId }), (encrypt) => encrypt({ plaintext: "probe" })),
  );
  const attempts: Record<Name, Effect.Effect<unknown, unknown, Bindings>> = {
    Decrypt: Effect.flatMap(KMS.Decrypt({ keyId }), (decrypt) => decrypt({ ciphertextBlob })),
    Encrypt: Effect.flatMap(KMS.Encrypt({ keyId }), (encrypt) => encrypt({ plaintext: "a" })),
    GenerateDataKey: Effect.flatMap(KMS.GenerateDataKey({ keyId }), (generate) => generate()),
    GetSecretValue: Effect.flatMap(KMS.GetSecretValue({ secretName }), (get) => get()),
    PutSecretValue: Effect.flatMap(KMS.PutSecretValue({ secretName }), (put) =>
      put({ secretData: "two" }),
    ),
  };
  return attempts;
};
/** A binding allows its own operation, on its own target, until a policy refuses it. */
const deployed = (
  name: Name,
  bind: Parameters<typeof deployApp>[1],
  test: (w: World) => Promise<void> = async () => {},
) =>
  inCloud(async (w) => {
    const { data, other } = Object((await deployApp(w, bind)).outputs);
    const target = /Secret/.test(name) ? "secret/app/password" : "key/" + data;
    expect(w.grantsOf("app")).toEqual([
      {
        Effect: "Allow",
        Action: ["kms:" + name],
        Resource: ["acs:kms:cn-hongkong:123456:" + target],
      },
    ]);
    const own = await attemptsOn(w, data, "app/password");
    expect(await w.permittedIn("app", own)).toEqual([name]);
    const others = await attemptsOn(w, other, "app/password-token");
    expect(await w.permittedIn("app", others)).toEqual([]);
    await test(w);
    w.refuseTo("app", "kms:" + name);
    expect(await w.permittedIn("app", own)).toEqual([]);
  });
/** Run with the account's own key, next to a key and a secret that no stack knows. */
const asAccount = <A>(
  program: Effect.Effect<A, unknown, Bindings>,
  check: (result: A, w: World) => void | Promise<void>,
) =>
  inCloud(async (w) => {
    w.cloud.services.addKey("data");
    await check(await w.runWith(w.accountEnvironment, program), w);
  });
const data = { keyId: "data" };
const plain = (bytes: Redacted.Redacted<Uint8Array>) => text(Redacted.value(bytes));

describe("Encrypt", () => {
  it(
    "may encrypt with its key and nothing else",
    deployed("Encrypt", (t) => KMS.Encrypt(t.data)),
  );
  it(
    "takes text and bytes, and names the key version",
    asAccount(
      Effect.gen(function* () {
        const encrypt = yield* KMS.Encrypt(data);
        const decrypt = yield* KMS.Decrypt(data);
        const bytes = yield* encrypt({ plaintext: new Uint8Array([0, 255, 10]) });
        const word = yield* encrypt({ plaintext: "ключ 🔑" });
        return { word, bytes: yield* decrypt(bytes), again: yield* decrypt(word) };
      }),
      ({ word, bytes, again }) => {
        expect(word).toEqual({
          ciphertextBlob: expect.stringMatching(/^[A-Za-z0-9+/]+=*$/),
          keyVersionId: "version-1",
        });
        expect(Redacted.value(bytes.plaintext)).toEqual(new Uint8Array([0, 255, 10]));
        expect(plain(again.plaintext)).toBe("ключ 🔑");
      },
    ),
  );
  it(
    "says which key is not there, and which one is disabled",
    inCloud(async (w) => {
      const encrypt = (keyId: string) =>
        w.runWith(
          w.accountEnvironment,
          Effect.flip(Effect.flatMap(KMS.Encrypt({ keyId }), (call) => call({ plaintext: "a" }))),
        );
      expect(await encrypt("gone")).toBeInstanceOf(Aliyun.AliyunNotFoundError);
      w.cloud.services.addKey("off").KeyState = "Disabled";
      expect(await encrypt("off")).toMatchObject({ code: "Rejected.Disabled", status: 409 });
    }),
  );
});

describe("Decrypt", () => {
  it(
    "may decrypt with its key and nothing else",
    deployed("Decrypt", (t) => KMS.Decrypt(t.data)),
  );
  it(
    "keeps the text sealed, and wants the context it was encrypted with",
    asAccount(
      Effect.gen(function* () {
        const encryptionContext = { tenant: "a & b", purpose: "test" };
        const encrypted = yield* (yield* KMS.Encrypt(data))({
          plaintext: "hidden",
          encryptionContext,
        });
        const decrypt = yield* KMS.Decrypt(data);
        const { ciphertextBlob } = encrypted;
        return {
          right: yield* decrypt({ ciphertextBlob, encryptionContext }),
          none: yield* Effect.flip(decrypt({ ciphertextBlob })),
        };
      }),
      ({ right, none }) => {
        expect(JSON.stringify(right) + String(right.plaintext)).not.toContain("hidden");
        expect(plain(right.plaintext)).toBe("hidden");
        expect(right.keyVersionId).toBe("version-1");
        expect(none).toMatchObject({ code: "InvalidParameter" });
      },
    ),
  );
});

describe("GenerateDataKey", () => {
  it(
    "may make data keys with its key and nothing else",
    deployed("GenerateDataKey", (t) => KMS.GenerateDataKey(t.data)),
  );
  it(
    "returns a key of the size asked for, which its blob decrypts to",
    asAccount(
      Effect.gen(function* () {
        const generate = yield* KMS.GenerateDataKey(data);
        const decrypt = yield* KMS.Decrypt(data);
        const encryptionContext = { file: "a" };
        const long = yield* generate();
        const short = yield* generate({ keySpec: "AES_128", encryptionContext });
        const { ciphertextBlob } = short;
        return { long, short, again: yield* decrypt({ ciphertextBlob, encryptionContext }) };
      }),
      ({ long, short, again }) => {
        expect(Redacted.value(long.plaintext)).toHaveLength(32);
        expect(Redacted.value(short.plaintext)).toHaveLength(16);
        expect(Redacted.value(again.plaintext)).toEqual(Redacted.value(short.plaintext));
        expect(short.keyVersionId).toBe("version-1");
      },
    ),
  );
});

describe("GetSecretValue", () => {
  it(
    "may read its secret and nothing else",
    deployed(
      "GetSecretValue",
      (t) => KMS.GetSecretValue(t.password),
      async (w) => {
        const read = Effect.flatMap(KMS.GetSecretValue({ secretName: "app/password" }), (get) =>
          Effect.all([
            get({ versionStage: "ACSPrevious" }),
            get(),
            Effect.flip(get({ versionId: "none" })),
          ]),
        );
        await w.runWith(
          w.accountEnvironment,
          Effect.flatMap(KMS.PutSecretValue({ secretName: "app/password" }), (put) =>
            put({ secretData: "two", versionId: "second" }),
          ),
        );
        const [previous, current, none] = await w.runIn("app", read);
        expect(Redacted.value(previous.secretData)).toBe("one");
        expect(previous.versionStages).toEqual(["ACSPrevious"]);
        expect(String(current.secretData)).not.toContain("two");
        expect(current).toEqual({
          secretData: Redacted.make("two"),
          secretDataType: "text",
          versionId: "second",
          versionStages: ["ACSCurrent"],
        });
        expect(none).toBeInstanceOf(Aliyun.AliyunNotFoundError);
      },
    ),
  );
});

describe("PutSecretValue", () => {
  it(
    "may write its secret, and not read it",
    deployed(
      "PutSecretValue",
      (t) => KMS.PutSecretValue(t.password),
      async (w) => {
        const written = await w.runIn(
          "app",
          Effect.gen(function* () {
            const put = yield* KMS.PutSecretValue({ secretName: "app/password" });
            const first = yield* put({ secretData: Redacted.make("three") });
            const second = yield* put({
              secretData: "Zm91cg==",
              secretDataType: "binary",
              versionId: "fourth",
            });
            const repeated = yield* Effect.flip(put({ secretData: "five", versionId: "fourth" }));
            return { first, second, repeated };
          }),
        );
        expect(written.first.versionId).toMatch(/^[0-9a-f-]{36}$/);
        expect(written.second).toEqual({ versionId: "fourth" });
        expect(written.repeated).toMatchObject({ status: 409, code: "Rejected.ResourceExist" });
        const { versions, current, previous } = w.cloud.services.secrets.get("app/password") ?? {};
        expect([previous, current]).toEqual([written.first.versionId, "fourth"]);
        expect(versions.get("fourth")).toEqual({
          SecretData: "Zm91cg==",
          SecretDataType: "binary",
        });
      },
    ),
  );
});

it(
  "grants what is outside the stack by ID, by name, or by resource name",
  inCloud(async (w) => {
    await w.deploy(
      FC.Function(
        "App",
        Effect.gen(function* () {
          yield* KMS.Encrypt({ keyId: "key-1" });
          yield* KMS.Decrypt({
            keyId: "key-2",
            arn: Aliyun.Arn.kmsArn("cn-hongkong", "1", "key/2"),
          });
          yield* KMS.GetSecretValue({ secretName: "a/b" });
          return { ...nodeFunction, functionName: "app" };
        }).pipe(Effect.provide(KMS.bindings)),
      ),
    );
    expect(w.grantsOf("app").flatMap(({ Action, Resource }) => [Action, Resource].flat())).toEqual([
      "kms:Decrypt",
      "acs:kms:cn-hongkong:1:key/2",
      "kms:Encrypt",
      "acs:kms:*:*:key/key-1",
      "kms:GetSecretValue",
      "acs:kms:*:*:secret/a/b",
    ]);
  }),
);
it(
  "grants every one of several targets that share a name",
  inCloud(async (w) => {
    const { Arn, MNS, SLS, CR } = Aliyun;
    const places = ["cn-hongkong", "ap-southeast-1"];
    const refs = places.map((region) => ({
      queue: { queueName: "jobs", region, arn: Arn.mnsArn(region, "1", "/queues/jobs") },
      secret: { secretName: "token", region, arn: Arn.kmsArn(region, "1", "secret/token") },
      store: {
        projectName: "logs-" + region,
        logstoreName: "app",
        region,
      },
      registry: {
        instanceId: "cri-1",
        region,
        instanceArn: Arn.crArn(region, "1", "instance/cri-1"),
      },
      fn: { functionName: "other", region, arn: Arn.fcArn(region, "1", "functions/other") },
    }));
    await w.deploy(
      FC.Function(
        "App",
        Effect.gen(function* () {
          for (const { queue, secret, store, registry, fn } of refs) {
            yield* MNS.SendMessage(queue);
            yield* KMS.GetSecretValue(secret);
            yield* SLS.PutLogs(store);
            yield* CR.GetAuthorizationToken(registry);
            yield* FC.InvokeFunction(fn);
          }
          return { ...nodeFunction, functionName: "app" };
        }).pipe(
          Effect.provide([MNS.bindings, KMS.bindings, SLS.bindings, CR.bindings, FC.bindings]),
        ),
      ),
    );
    const granted = w.grantsOf("app").flatMap(({ Resource }) => Resource);
    expect(granted.toSorted()).toEqual(
      refs
        .flatMap(({ queue, secret, store, registry, fn }) => [
          queue.arn + "/messages",
          secret.arn,
          `acs:log:*:*:project/${store.projectName}/logstore/app`,
          registry.instanceArn,
          fn.arn,
        ])
        .toSorted(),
    );
  }),
);
