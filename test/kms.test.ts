import { describe, expect, it } from "vitest";
import { Effect, Redacted } from "effect";
import * as Aliyun from "../src/index.ts";
import { failure, inCloud, lost, type World } from "./world.ts";

const { KMS } = Aliyun;
const onlyKey = (w: World) => {
  const [key, ...others] = w.cloud.services.keys.values();
  expect(others).toEqual([]);
  return key;
};

describe("Key", () => {
  it(
    "is created, stays, changes in place, repairs drift and is scheduled for its deletion",
    inCloud(async (w) => {
      let props: Aliyun.KMS.KeyProps = { description: "customer data" };
      const stack = Effect.suspend(() => KMS.Key("Data", props));
      const first = await w.deploy(stack);
      const { KeyId: keyId } = onlyKey(w);
      expect(first.outputs).toEqual({
        keyId,
        arn: `acs:kms:cn-hongkong:123456:key/${keyId}`,
        region: "cn-hongkong",
        description: "customer data",
        keySpec: "Aliyun_AES_256",
        keyUsage: "ENCRYPT/DECRYPT",
        origin: "Aliyun_KMS",
        protectionLevel: "SOFTWARE",
        keyState: "Enabled",
      });
      // The default that is written out is no change.
      props = { description: "customer data", keySpec: "Aliyun_AES_256" };
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 1, update: 0, replace: 0 });
      expect(await w.drifted(stack)).toEqual([]);
      onlyKey(w).KeyState = "Disabled";
      expect(await w.drifted(stack)).toEqual(["Data"]);

      props = { enabled: false };
      expect(await w.deploy(stack)).toMatchObject({
        summary: { update: 1 },
        outputs: { keyId, description: "", keyState: "Disabled" },
      });
      props = { pendingWindowInDays: 7 };
      expect((await w.deploy(stack)).outputs).toMatchObject({ keyId, keyState: "Enabled" });

      const before = Date.now();
      await w.destroy(stack);
      const { KeyState, DeleteDate } = onlyKey(w);
      expect(KeyState).toBe("PendingDeletion");
      expect(Math.round((Date.parse(DeleteDate) - before) / 86_400_000)).toBe(7);
    }),
  );
  it(
    "is replaced when what cannot change does",
    inCloud(async (w) => {
      let props: Aliyun.KMS.KeyProps = {};
      const stack = Effect.suspend(() => KMS.Key("Data", props));
      await w.deploy(stack);
      for (const change of [
        { keySpec: "RSA_2048" },
        { keySpec: "RSA_2048", keyUsage: "ENCRYPT/DECRYPT" },
        { keySpec: "RSA_2048", keyUsage: "ENCRYPT/DECRYPT", origin: "EXTERNAL" },
        { dkmsInstanceId: "kst-test" },
      ] as const) {
        props = change;
        expect((await w.deploy(stack)).summary).toMatchObject({ replace: 1 });
      }
      const states = [...w.cloud.services.keys.values()].map((key) => key.KeyState);
      expect(states).toEqual([...Array(4).fill("PendingDeletion"), "Enabled"]);
      expect((await w.deploy(stack)).outputs).toMatchObject({ dkmsInstanceId: "kst-test" });
    }),
  );
  it(
    "leaves a key alone that waits for its material",
    inCloud(async (w) => {
      const stack = KMS.Key("Own", { origin: "EXTERNAL" });
      expect((await w.deploy(stack)).outputs).toMatchObject({ keyState: "PendingImport" });
      expect(w.cloud.actions).not.toContain("EnableKey");
    }),
  );
  it(
    "finds the key of a create whose answer got lost",
    inCloud(async (w) => {
      // Other keys fill the pages before it.
      for (const id of ["one", "two", "three"]) w.cloud.services.addKey(id);
      const stack = KMS.Key("Data", { description: "once" });
      w.cloud.faults.set("CreateKey", [lost]);
      expect(await failure(w, stack)).toContain("InternalError");
      expect(w.cloud.services.keys.size).toBe(4);
      await w.deploy(stack);
      expect(w.cloud.services.keys.size).toBe(4);
      expect(w.count("CreateKey")).toBe(1);
    }),
  );
  it(
    "comes back when only its deletion was scheduled, and is not made anew when it is gone",
    inCloud(async (w) => {
      let description = "first";
      const stack = Effect.suspend(() => KMS.Key("Data", { description }));
      const { outputs } = await w.deploy(stack);
      onlyKey(w).KeyState = "PendingDeletion";
      description = "second";
      expect((await w.deploy(stack)).outputs).toEqual({ ...Object(outputs), description });

      const { KeyId } = onlyKey(w);
      w.cloud.services.keys.clear();
      description = "third";
      expect(await failure(w, stack)).toContain(`KMS key ${KeyId} is gone`);
      expect(w.cloud.services.keys.size).toBe(0);
      // Nothing is left to delete.
      await w.destroy(stack);
      expect(w.cloud.actions).not.toContain("ScheduleKeyDeletion");
    }),
  );
  it(
    "refuses a pending window that KMS does not have",
    inCloud(async (w) => {
      for (const pendingWindowInDays of [6, 367, Number.NaN])
        expect(await failure(w, KMS.Key("Data", { pendingWindowInDays }))).toContain(
          "pendingWindowInDays must be between 7 and 366",
        );
      expect(w.cloud.services.keys.size).toBe(0);
    }),
  );
});

describe("Alias", () => {
  const twoKeys = (current: { key: "Blue" | "Green"; aliasName?: string }) =>
    Effect.gen(function* () {
      const keys = { Blue: yield* KMS.Key("Blue"), Green: yield* KMS.Key("Green") };
      const alias = yield* KMS.Alias("Current", {
        aliasName: current.aliasName ?? "alias/app/data",
        keyId: keys[current.key].keyId,
      });
      return { alias, blue: keys.Blue.keyId, green: keys.Green.keyId };
    });
  it(
    "moves to another key in place, on whatever page of the list it is",
    inCloud(async (w) => {
      const { aliases, settings, addKey } = w.cloud.services;
      settings.pageSize = 2;
      addKey("other");
      for (const name of ["alias/a", "alias/b", "alias/c"])
        aliases.set(name, { AliasName: name, KeyId: "other" });
      const current: { key: "Blue" | "Green"; aliasName?: string } = { key: "Blue" };
      const stack = Effect.suspend(() => twoKeys(current));
      const first = Object(await w.deploy(stack)).outputs;
      expect(first.alias).toEqual({
        aliasName: "alias/app/data",
        keyId: first.blue,
        arn: "acs:kms:cn-hongkong:123456:alias/app/data",
        region: "cn-hongkong",
      });
      expect(await w.drifted(stack)).toEqual([]);
      aliases.get("alias/app/data").KeyId = "other";
      expect(await w.drifted(stack)).toEqual(["Current"]);

      current.key = "Green";
      expect(await w.deploy(stack)).toMatchObject({
        summary: { update: 1, replace: 0 },
        outputs: { alias: { keyId: first.green } },
      });
      current.aliasName = "alias/app/other";
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 1 });
      expect([...aliases.keys()]).toEqual(["alias/a", "alias/b", "alias/c", "alias/app/other"]);
      // Somebody else has deleted it already.
      aliases.delete("alias/app/other");
      await w.destroy(stack);
      expect(aliases.size).toBe(3);
    }),
  );
  it(
    "takes over an alias only when told to, and a half created one always",
    inCloud(async (w) => {
      const { aliases, addKey } = w.cloud.services;
      addKey("other");
      aliases.set("alias/app", { AliasName: "alias/app", KeyId: "other" });
      const stack = Effect.flatMap(KMS.Key("Data"), ({ keyId }) =>
        KMS.Alias("Current", { aliasName: "alias/app", keyId }),
      );
      await expect(w.deploy(stack)).rejects.toThrow();
      expect(aliases.get("alias/app").KeyId).toBe("other");
      await w.adopt(stack);
      expect(aliases.get("alias/app").KeyId).not.toBe("other");

      const generated = KMS.Alias("Generated", { keyId: "other" });
      w.cloud.faults.set("CreateAlias", [lost]);
      expect(await failure(w, generated)).toContain("InternalError");
      expect((await w.deploy(generated)).outputs).toMatchObject({
        aliasName: expect.stringMatching(/^alias\/world-generated-/),
      });
      expect(aliases.size).toBe(1);
    }),
  );
  it(
    "refuses names that KMS does not take",
    inCloud(async (w) => {
      for (const aliasName of ["app", "alias/", "alias/acs/oss", "alias/a b"])
        expect(await failure(w, KMS.Alias("Bad", { aliasName, keyId: "any" }))).toContain(
          "An alias is alias/",
        );
      expect(w.cloud.actions).not.toContain("CreateAlias");
    }),
  );
});

describe("Secret", () => {
  const secretOf = (w: World, name = "app/password") => w.cloud.services.secrets.get(name);
  const password = (value: string, props: Partial<Aliyun.KMS.SecretProps> = {}) =>
    KMS.Secret("Password", {
      secretName: "app/password",
      secretData: Redacted.make(value),
      ...props,
    });
  it(
    "keeps the version before, changes in place and is restored until it is gone",
    inCloud(async (w) => {
      let stack = password("one", { description: "first" });
      expect((await w.deploy(stack)).outputs).toEqual({
        secretName: "app/password",
        arn: "acs:kms:cn-hongkong:123456:secret/app/password",
        region: "cn-hongkong",
        description: "first",
      });
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 1 });
      expect(await w.drifted(stack)).toEqual([]);

      stack = password("two", { description: "first" });
      expect((await w.deploy(stack)).summary).toMatchObject({ update: 1 });
      const { versions, current, previous } = secretOf(w);
      expect(versions.get(current)).toEqual({ SecretData: "two", SecretDataType: "text" });
      expect(versions.get(previous)).toEqual({ SecretData: "one", SecretDataType: "text" });
      expect(w.cloud.actions).not.toContain("UpdateSecret");

      // Another description adds no version.
      stack = password("two");
      await w.deploy(stack);
      expect(secretOf(w)).toMatchObject({ Description: "", current });
      stack = password("dHdv", { secretDataType: "binary" });
      await w.deploy(stack);
      expect(versions.get(secretOf(w).current)).toMatchObject({ SecretDataType: "binary" });
      expect(versions.size).toBe(3);

      const before = Date.now();
      await w.destroy(stack);
      const days = (Date.parse(secretOf(w).PlannedDeleteTime) - before) / 86_400_000;
      expect(Math.round(days)).toBe(30);
      // It keeps its name until then, so the next deployment has to say that it wants this one.
      await expect(w.deploy(stack)).rejects.toThrow();
      await w.adopt(stack);
      expect(secretOf(w).PlannedDeleteTime).toBeUndefined();
      expect(w.count("CreateSecret")).toBe(1);
    }),
  );
  it(
    "is deleted for good by true alone",
    inCloud(async (w) => {
      for (const forceDeleteWithoutRecovery of [undefined, false, "false", "true", 1]) {
        const props = { forceDeleteWithoutRecovery, recoveryWindowInDays: 7 };
        // Configuration that nobody checked, as untyped code would pass it on.
        const stack = password("one", props as Partial<Aliyun.KMS.SecretProps>);
        await w.adopt(stack);
        await w.destroy(stack);
        expect(secretOf(w)?.PlannedDeleteTime, String(forceDeleteWithoutRecovery)).toBeDefined();
      }
      const stack = password("one", { forceDeleteWithoutRecovery: true });
      await w.adopt(stack);
      await w.destroy(stack);
      expect(secretOf(w)).toBeUndefined();
    }),
  );
  it(
    "is deleted for good also when it already waits for that, or is gone",
    inCloud(async (w) => {
      const stack = password("one", { forceDeleteWithoutRecovery: true });
      await w.deploy(stack);
      secretOf(w).PlannedDeleteTime = "2099-01-01T00:00:00Z";
      await w.destroy(stack);
      expect(secretOf(w)).toBeUndefined();
      await w.deploy(stack);
      w.cloud.services.secrets.clear();
      await w.destroy(stack);
      expect(w.count("DeleteSecret")).toBe(1);

      const kept = password("one");
      await w.deploy(kept);
      secretOf(w).PlannedDeleteTime = "2099-01-01T00:00:00Z";
      await w.destroy(kept);
      expect(secretOf(w).PlannedDeleteTime).toBe("2099-01-01T00:00:00Z");
    }),
  );
  it(
    "makes room for a secret of the same name with another key",
    inCloud(async (w) => {
      const { addKey, secrets } = w.cloud.services;
      for (const id of ["key-blue", "key-green"]) addKey(id);
      const force = { forceDeleteWithoutRecovery: true };
      await w.deploy(password("one", { ...force, encryptionKeyId: "key-blue" }));
      const green = password("one", { ...force, encryptionKeyId: "key-green" });
      expect((await w.deploy(green)).summary).toMatchObject({ replace: 1 });
      expect([...secrets.values()]).toMatchObject([{ EncryptionKeyId: "key-green" }]);
      await w.destroy(green);

      // Without the force the old secret keeps the name, and its key.
      await w.deploy(password("one", { encryptionKeyId: "key-blue" }));
      const kept = password("one", { encryptionKeyId: "key-green" });
      expect(await failure(w, kept)).toContain("would keep its name for days");
      expect(secretOf(w).PlannedDeleteTime).toBeUndefined();
      // Neither does another stack get a key that this secret does not have.
      await w.destroy(password("one"));
      await expect(w.adopt(kept)).rejects.toThrow(/exists with another key or instance/);
      expect(secretOf(w).PlannedDeleteTime).toBeDefined();
      expect(secretOf(w)).toMatchObject({
        EncryptionKeyId: "key-blue",
        PlannedDeleteTime: expect.any(String),
      });
    }),
  );
  const here = { region: "cn-hongkong" } as const;
  it.each<[string, Partial<Aliyun.KMS.SecretProps>, Partial<Aliyun.KMS.SecretProps>]>([
    ["starts to name the region it is in", {}, here],
    ["stops naming the region it is in", here, {}],
  ])("makes room for a replacement that %s, or refuses it", (_, before, after) =>
    inCloud(async (w) => {
      const { addKey, secrets } = w.cloud.services;
      for (const id of ["key-blue", "key-green"]) addKey(id);
      const blue = { ...before, encryptionKeyId: "key-blue" };
      const green = { ...after, encryptionKeyId: "key-green" };
      await w.deploy(password("one", blue));
      expect(await failure(w, password("one", green))).toContain("would keep its name for days");
      expect(secretOf(w)).toMatchObject({ EncryptionKeyId: "key-blue" });
      expect(w.count("DeleteSecret")).toBe(0);

      const force = { forceDeleteWithoutRecovery: true };
      await w.deploy(password("one", { ...blue, ...force }));
      const next = password("one", { ...green, ...force });
      expect((await w.deploy(next)).summary).toMatchObject({ replace: 1 });
      expect([...secrets.values()]).toMatchObject([{ EncryptionKeyId: "key-green" }]);
      const writes = w.cloud.actions.filter((action) => /^(?:Create|Delete)Secret$/.test(action));
      expect(writes).toEqual(["CreateSecret", "DeleteSecret", "CreateSecret"]);
    })(),
  );
  it(
    "makes room under a generated name that it is given, and under one not known yet",
    inCloud(async (w) => {
      const { addKey, secrets } = w.cloud.services;
      for (const id of ["key-blue", "key-green"]) addKey(id);
      let force = {};
      const named = (secretName: string | undefined, encryptionKeyId: string) =>
        password("one", { ...force, secretName, encryptionKeyId });
      await w.deploy(named(undefined, "key-blue"));
      const [generated] = secrets.keys();
      const problem = `KMS secret ${generated} would keep its name for days`;
      expect(await failure(w, named(generated, "key-green"))).toContain(problem);
      // Without a name in its props the replacement gets another one, next to the old secret.
      expect((await w.deploy(named(undefined, "key-green"))).summary).toMatchObject({ replace: 1 });
      expect(secrets.size).toBe(2);

      // The queue is replaced, so nobody knows its name before the deployment.
      let queueName = "one";
      let encryptionKeyId = "key-blue";
      const stack = Effect.suspend(() =>
        Effect.gen(function* () {
          const queue = yield* Aliyun.MNS.Queue("Jobs", { queueName });
          return yield* KMS.Secret("Token", {
            ...force,
            secretName: queue.queueName,
            secretData: Redacted.make("token"),
            encryptionKeyId,
          });
        }),
      );
      await w.deploy(stack);
      [queueName, encryptionKeyId] = ["two", "key-green"];
      expect(await failure(w, stack)).toContain("KMS secret one would keep its name for days");
      expect(secretOf(w, "one").PlannedDeleteTime).toBeUndefined();
      [queueName, encryptionKeyId] = ["one", "key-blue"];
      force = { forceDeleteWithoutRecovery: true };
      await w.deploy(stack);
      [queueName, encryptionKeyId] = ["two", "key-green"];
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 2 });
      expect(secretOf(w, "one")).toBeUndefined();
      expect(secretOf(w, "two")).toMatchObject({ EncryptionKeyId: "key-green" });
    }),
  );
  it(
    "is replaced when it gives up its own key",
    inCloud(async (w) => {
      w.cloud.services.addKey("key-blue");
      const force = { forceDeleteWithoutRecovery: true };
      const own = { encryptionKeyId: "key-blue" };
      await w.deploy(password("one", own));
      expect(await failure(w, password("one"))).toContain("would keep its name for days");
      await w.deploy(password("one", { ...own, ...force }));
      expect((await w.deploy(password("one", force))).summary).toMatchObject({ replace: 1 });
      expect(secretOf(w)).not.toHaveProperty("EncryptionKeyId");
    }),
  );
  it(
    "resumes a create whose answer got lost, with a generated name",
    inCloud(async (w) => {
      const stack = KMS.Secret("Token", { secretData: Redacted.make("one") });
      w.cloud.faults.set("CreateSecret", [lost]);
      expect(await failure(w, stack)).toContain("InternalError");
      await w.deploy(stack);
      expect([...w.cloud.services.secrets.keys()]).toEqual([
        expect.stringMatching(/^world-token-/),
      ]);
      expect(w.count("CreateSecret")).toBe(1);
      expect(w.count("PutSecretValue")).toBe(0);
    }),
  );
  it(
    "never shows its value",
    inCloud(async (w) => {
      const stack = password("s3cret-value");
      const plan = await w.deploy(stack);
      expect(JSON.stringify(plan)).not.toContain("s3cret-value");
      w.cloud.faults.set("PutSecretValue", [{ status: 400, code: "InvalidParameter" }]);
      const message = await failure(w, password("0ther-value"));
      expect(message).toContain("InvalidParameter");
      expect(message).not.toContain("0ther-value");
    }),
  );
  it(
    "refuses names and windows that KMS does not have",
    inCloud(async (w) => {
      for (const secretName of ["acs/app", "a b", "a".repeat(193)])
        expect(await failure(w, password("one", { secretName }))).toContain("A secret name is");
      for (const recoveryWindowInDays of [6, 31])
        expect(await failure(w, password("one", { recoveryWindowInDays }))).toContain(
          "recoveryWindowInDays must be between 7 and 30",
        );
      expect(w.cloud.services.secrets.size).toBe(0);
    }),
  );
});
