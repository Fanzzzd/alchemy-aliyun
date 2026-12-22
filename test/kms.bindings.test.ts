import { describe, expect, it, vi } from "vitest";
import { Effect, Redacted } from "effect";
import * as Aliyun from "../src/index.ts";
import { otherHosts, Worker } from "./otherCloud.ts";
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
/** Deploy a function that may do what `bind` asks for, in an account with keys, an alias and secrets. */
const withKeys = (
  bind: Effect.Effect<unknown, never, Bindings>,
  test: (w: World) => Promise<void>,
) =>
  inCloud(async (w) => {
    const { addKey, rpc } = w.cloud.services;
    for (const id of ["data", "other"]) addKey(id);
    rpc("kms", "CreateAlias", { AliasName: "alias/app", KeyId: "data" });
    const secret = { VersionId: "1", SecretData: "one" };
    rpc("kms", "CreateSecret", { ...secret, SecretName: "plain" });
    rpc("kms", "CreateSecret", { ...secret, SecretName: "sealed", EncryptionKeyId: "alias/app" });
    await w.deploy(
      FC.Function(
        "App",
        Effect.as(bind, { ...nodeFunction, functionName: "app" }).pipe(
          Effect.provide(KMS.bindings),
        ) as never,
      ),
    );
    await test(w);
  });
const arnOf = (resource: string) => "acs:kms:cn-hongkong:123456:" + resource;
/** The grants of the function in short, as `<action> <resource>`. */
const grantsOf = (w: World) =>
  w
    .grantsOf("app")
    .flatMap(({ Action, Resource }) =>
      [Action].flat().flatMap((action) => [Resource].flat().map((r) => `${action} ${r}`)),
    )
    .toSorted();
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

describe("Decrypt for a role that may use two keys", () => {
  const keys = { data: arnOf("key/data"), other: arnOf("key/other") };
  const both = Effect.gen(function* () {
    yield* KMS.Decrypt({ keyId: "data", arn: keys.data });
    yield* KMS.Decrypt({ keyId: "other", arn: keys.other });
  });
  it.each<[string, Aliyun.KMS.KeyRef]>([
    ["its ID", data],
    ["its resource name", { keyId: keys.data }],
    ["both", { keyId: "data", arn: keys.data }],
    ["an alias and its resource name", { keyId: "alias/app", arn: keys.data }],
    ["two resource names", { keyId: arnOf("alias/app"), arn: keys.data }],
    ["the same one twice", { keyId: keys.data, arn: keys.data }],
  ])("opens the data of its own key alone, named by %s", (_, key) =>
    withKeys(both, async (w) => {
      const { own, foreign } = await w.runWith(
        w.accountEnvironment,
        Effect.gen(function* () {
          return {
            own: yield* (yield* KMS.Encrypt(data))({ plaintext: "mine" }),
            foreign: yield* (yield* KMS.Encrypt({ keyId: "other" }))({ plaintext: "theirs" }),
          };
        }),
      );
      w.cloud.decisions.length = 0;
      const [opened, refused, elsewhere] = await w.runIn(
        "app",
        Effect.gen(function* () {
          const decrypt = yield* KMS.Decrypt(key);
          const other = yield* KMS.Decrypt({ keyId: "other" });
          return [
            yield* decrypt(own),
            yield* Effect.flip(decrypt(foreign)),
            yield* other(foreign),
          ] as const;
        }),
      );
      expect(plain(opened.plaintext)).toBe("mine");
      expect(plain(elsewhere.plaintext)).toBe("theirs");
      // RAM lets all three through, so the binding is what refuses.
      expect(w.count("Decrypt")).toBe(3);
      expect(w.cloud.decisions.every((decision) => decision.allowed)).toBe(true);
      expect(refused).toBeInstanceOf(Aliyun.AliyunValidationError);
      expect(refused).toMatchObject({
        message: "KMS decrypted this data with key other, but this binding is for key data",
      });
      const shown = JSON.stringify(refused) + String(refused);
      for (const secret of ["theirs", Buffer.from("theirs").toString("base64")])
        expect(shown).not.toContain(secret);
    })(),
  );
  it(
    "compares the key of a resource too, whose ID the host has in its environment",
    inCloud(async (w) => {
      let decrypt!: Effect.Success<ReturnType<typeof KMS.Decrypt>>;
      let read!: Effect.Success<ReturnType<typeof KMS.GetSecretValue>>;
      const app = Effect.gen(function* () {
        const own = yield* KMS.Key("Own");
        const foreign = yield* KMS.Key("Foreign");
        const secret = yield* KMS.Secret("Password", {
          secretData: Redacted.make("one"),
          encryptionKeyId: foreign.keyId,
        });
        yield* Worker(
          "Api",
          {},
          Effect.gen(function* () {
            decrypt = yield* KMS.Decrypt(own);
            // It brings the permission to decrypt with the other key.
            read = yield* KMS.GetSecretValue(secret);
            return {};
          }).pipe(Effect.provide(KMS.bindings)),
        );
        return { own: own.keyId, foreign: foreign.keyId };
      });
      const { own, foreign } = Object((await w.deploy(app)).outputs);
      const seal = (keyId: string) =>
        w.runWith(
          w.accountEnvironment,
          Effect.flatMap(KMS.Encrypt({ keyId }), (encrypt) => encrypt({ plaintext: keyId })),
        );
      const [mine, theirs] = [await seal(own), await seal(foreign)];
      w.cloud.decisions.length = 0;
      vi.stubGlobal("__ALCHEMY_RUNTIME__", true);
      try {
        const [opened, refused, value] = await w.runWith(
          {
            ...otherHosts.get("Api"),
            ALIBABA_CLOUD_ENDPOINT_OVERRIDE: w.cloud.credentials.endpointOverride,
          },
          Effect.all([decrypt(mine), Effect.flip(decrypt(theirs)), read()], { concurrency: 1 }),
        );
        expect(plain(opened.plaintext)).toBe(own);
        expect(refused).toMatchObject({
          message: `KMS decrypted this data with key ${foreign}, but this binding is for key ${own}`,
        });
        expect(Redacted.value(value.secretData)).toBe("one");
        expect(w.cloud.decisions.every((decision) => decision.allowed)).toBe(true);
      } finally {
        vi.unstubAllGlobals();
      }
    }),
  );
  const unknown = "does not tell which key it is";
  const noKey = "is not the arn of a key, which is acs:kms:<region>:<account>:key/<id>";
  const apart = "are not the same key";
  it.each<[string, string, Aliyun.KMS.KeyRef[]]>([
    ["an alias alone", unknown, [{ keyId: "alias/app" }, { keyId: arnOf("alias/app") }]],
    ["no name at all", unknown, [{ keyId: "" }, { keyId: "key/data" }, { keyId: "da*" }]],
    [
      "an alias with an arn that is none of a key",
      noKey,
      [
        "data",
        "",
        "key/data",
        "alias/app",
        arnOf("alias/app"),
        arnOf("secret/data"),
        arnOf("key/"),
        arnOf("key/*"),
        arnOf("key/data/more"),
        arnOf("key/data") + "\n",
        " " + arnOf("key/data"),
        "acs:kms:*:*:key/data",
        "acs:kms:::key/data",
        "acs:oss:cn-hongkong:123456:key/data",
        "arn:kms:cn-hongkong:123456:key/data",
      ].map((arn) => ({ keyId: "alias/app", arn })),
    ],
    ["an ID with a bare ID as its arn", noKey, [{ keyId: "data", arn: "data" }]],
    [
      "an ID with the arn of another key",
      apart,
      [
        { keyId: "other", arn: keys.data },
        { keyId: keys.other, arn: keys.data },
        { keyId: "", arn: keys.data },
        { keyId: "key/data", arn: keys.data },
      ],
    ],
    [
      "resource names in two places",
      apart,
      [
        { keyId: "acs:kms:cn-beijing:123456:key/data", arn: keys.data },
        { keyId: "acs:kms:cn-hongkong:654321:key/data", arn: keys.data },
        { keyId: "acs:kms:cn-beijing:123456:alias/app", arn: keys.data },
      ],
    ],
  ])("does not guess the key of %s, and sends nothing", (_, message, targets) =>
    withKeys(both, async (w) => {
      const errors = await w.runIn(
        "app",
        Effect.forEach(targets, (key) =>
          Effect.gen(function* () {
            return yield* Effect.flip((yield* KMS.Decrypt(key))({ ciphertextBlob: "YQ==" }));
          }),
        ),
      );
      for (const error of errors) {
        expect(error).toBeInstanceOf(Aliyun.AliyunValidationError);
        expect(error).toMatchObject({ message: expect.stringContaining(message) });
      }
      expect(w.count("Decrypt")).toBe(0);
    })(),
  );
});

describe("a key named by its alias", () => {
  const alias = { keyId: "alias/app" };
  const bindAll = (key: Aliyun.KMS.KeyRef) =>
    Effect.all([KMS.Encrypt(key), KMS.GenerateDataKey(key), KMS.Decrypt(key)]);
  const attempts = (w: World, key: Aliyun.KMS.KeyRef) =>
    w.runWith(
      w.accountEnvironment,
      Effect.gen(function* () {
        const sealed = yield* (yield* KMS.Encrypt(alias))({ plaintext: "a" });
        return {
          Encrypt: Effect.flatMap(KMS.Encrypt(key), (encrypt) => encrypt({ plaintext: "a" })),
          GenerateDataKey: Effect.flatMap(KMS.GenerateDataKey(key), (generate) => generate()),
          Decrypt: Effect.flatMap(KMS.Decrypt(key), (decrypt) => decrypt(sealed)),
        };
      }),
    );
  const named = { ...alias, arn: arnOf("key/data") };
  it(
    "is granted by its resource name, which RAM checks",
    withKeys(bindAll(named), async (w) => {
      const names = ["Encrypt", "GenerateDataKey", "Decrypt"];
      expect(grantsOf(w)).toEqual(names.map((name) => `kms:${name} ${named.arn}`).toSorted());
      expect(await w.permittedIn("app", await attempts(w, named))).toEqual(names);
      // The alias now stands for a key that nobody granted.
      w.cloud.services.rpc("kms", "UpdateAlias", { AliasName: "alias/app", KeyId: "other" });
      expect(await w.permittedIn("app", await attempts(w, named))).toEqual([]);
    }),
  );
  it(
    "is not granted by the alias",
    withKeys(bindAll(alias), async (w) => {
      expect(await w.permittedIn("app", await attempts(w, named))).toEqual([]);
    }),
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

describe("a secret with a key of its own", () => {
  const attempts = (
    secretName: string,
  ): Record<string, Effect.Effect<unknown, unknown, Bindings>> => ({
    GetSecretValue: Effect.flatMap(KMS.GetSecretValue({ secretName }), (get) => get()),
    PutSecretValue: Effect.flatMap(KMS.PutSecretValue({ secretName }), (put) =>
      put({ secretData: "two" }),
    ),
  });
  const operations = [
    ["GetSecretValue", "Decrypt"],
    ["PutSecretValue", "GenerateDataKey"],
  ] as const;
  it.each(operations)("lets %s use that key alone, with kms:%s", (name, onKey) =>
    inCloud(async (w) => {
      const { keyId } = Object(
        (
          await w.deploy(
            Effect.gen(function* () {
              const key = yield* KMS.Key("Vault");
              yield* KMS.Key("Other");
              const secret = yield* KMS.Secret("Password", {
                secretName: "password",
                secretData: Redacted.make("one"),
                encryptionKeyId: key.keyId,
              });
              yield* FC.Function(
                "App",
                Effect.gen(function* () {
                  yield* KMS[name](secret);
                  return { ...nodeFunction, functionName: "app" };
                }).pipe(Effect.provide(KMS.bindings)) as never,
              );
              return { keyId: key.keyId };
            }),
          )
        ).outputs,
      );
      expect(grantsOf(w)).toEqual(
        [
          `kms:${name} ${arnOf("secret/password")}`,
          `kms:${onKey} ${arnOf("key/" + keyId)}`,
        ].toSorted(),
      );
      expect(await w.permittedIn("app", attempts("password"))).toEqual([name]);
      w.refuseTo("app", "kms:" + onKey);
      expect(await w.permittedIn("app", attempts("password"))).toEqual([]);
    })(),
  );
  describe.each(operations)("that %s names by reference", (name, onKey) => {
    const arn = arnOf("secret/sealed");
    it.each<[string, Aliyun.KMS.SecretRef, string[]]>([
      [
        "its name and its key",
        { secretName: "sealed", encryptionKeyId: "data" },
        ["acs:kms:*:*:secret/sealed", "acs:kms:*:*:key/data"],
      ],
      [
        "its resource name and its key",
        { secretName: "sealed", arn, encryptionKeyId: "data" },
        [arn, arnOf("key/data")],
      ],
      [
        "its resource name and that of its key",
        { secretName: "sealed", arn, encryptionKeyId: arnOf("key/data") },
        [arn, arnOf("key/data")],
      ],
    ])("is granted by %s", (_, secret, [own, key]) =>
      withKeys(KMS[name](secret), async (w) => {
        expect(grantsOf(w)).toEqual([`kms:${name} ${own}`, `kms:${onKey} ${key}`].toSorted());
        expect(await w.permittedIn("app", attempts("sealed"))).toEqual([name]);
        // The permission on the key opens no other secret.
        expect(await w.permittedIn("app", attempts("plain"))).toEqual([]);
      })(),
    );
    it.each<[string, Partial<Aliyun.KMS.SecretRef>]>([
      ["does not name its key", {}],
      ["names another key", { encryptionKeyId: "other" }],
    ])("is refused when the reference %s", (_, more) =>
      withKeys(KMS[name]({ secretName: "sealed", ...more }), async (w) => {
        w.cloud.decisions.length = 0;
        expect(await w.permittedIn("app", attempts("sealed"))).toEqual([]);
        expect(w.cloud.decisions.filter((d) => !d.allowed)).toContainEqual(
          expect.objectContaining({ action: "kms:" + onKey, resource: arnOf("key/data") }),
        );
      })(),
    );
    it(
      "asks for nothing on a key when KMS manages it",
      withKeys(KMS[name]({ secretName: "plain" }), async (w) => {
        expect(grantsOf(w)).toEqual([`kms:${name} acs:kms:*:*:secret/plain`]);
        expect(await w.permittedIn("app", attempts("plain"))).toEqual([name]);
      }),
    );
  });
  it(
    "is granted twice when two references differ in the key alone",
    withKeys(
      Effect.all([
        KMS.GetSecretValue({ secretName: "sealed" }),
        KMS.GetSecretValue({ secretName: "sealed", encryptionKeyId: "data" }),
      ]),
      async (w) => {
        expect(await w.permittedIn("app", attempts("sealed"))).toEqual(["GetSecretValue"]);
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
