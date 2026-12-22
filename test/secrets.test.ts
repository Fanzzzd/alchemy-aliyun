import { afterEach, describe, expect, it, vi } from "vitest";
import * as Alchemy from "alchemy";
import * as Alchemist from "alchemy/Alchemist";
import { Config, Effect, Option, Redacted } from "effect";
import * as Aliyun from "../src/index.ts";
import { execute, inCloud, type World } from "./world.ts";

afterEach(() => void vi.unstubAllEnvs());

/** Secrets that some other stack or person made. */
async function seed(w: World, values: Record<string, string>) {
  for (const [secretName, secretData] of Object.entries(values)) {
    const form = { SecretName: secretName, SecretData: secretData, VersionId: "v1" };
    expect(w.cloud.services.rpc("kms", "CreateSecret", form).status).toBe(200);
  }
}
/** Plan a stack that reads its config from KMS, and return what `read` found there. */
async function load<A>(
  w: World,
  options: Parameters<typeof Aliyun.Secrets>[0],
  read: Config.Config<A>,
  environment: Record<string, string> = w.accountEnvironment,
) {
  for (const name of Object.keys(process.env))
    if (name.startsWith("ALIBABA_CLOUD_")) vi.stubEnv(name, undefined);
  // Without a login in the environment there is none, instead of the one of whoever runs this.
  for (const [name, value] of Object.entries({ CI: "true", ...environment }))
    vi.stubEnv(name, value);
  let found: A | undefined;
  const stack = Alchemy.Stack(
    "Shop",
    {
      providers: Aliyun.providers(),
      state: Alchemy.inMemoryState(),
      secrets: [Aliyun.Secrets(options)],
    },
    Effect.gen(function* () {
      found = yield* read;
      yield* Aliyun.VPC.Vpc("Network", { cidrBlock: "10.0.0.0/16" });
    }),
  );
  await execute(Alchemist.plan({ stack, stage: "prod", operation: "deploy" }));
  return found as A;
}

describe("Secrets", () => {
  it(
    "loads the secrets under a prefix, on every page, into the config",
    inCloud(async (w) => {
      w.cloud.services.settings.pageSize = 2;
      await seed(w, {
        "other/API_KEY": "wrong",
        "shop/prod/API_KEY": "key & more",
        "shop/prod/EMPTY": "",
        "shop/prod/nested/API_KEY": "wrong",
        "shop/prod/": "wrong",
        "shop/prod/GONE": "wrong",
        "shop/prod/LAST": "last",
      });
      const gone = { SecretName: "shop/prod/GONE", RecoveryWindowInDays: "7" };
      w.cloud.services.rpc("kms", "DeleteSecret", gone);
      const missing = (name: string) => Config.option(Config.String(name));
      const values = await load(
        w,
        ({ stage }) => ({ prefix: `shop/${stage}/` }),
        Config.all({
          key: Config.Redacted("API_KEY"),
          empty: Config.String("EMPTY"),
          last: Config.String("LAST"),
          gone: missing("GONE"),
          nested: missing("nested/API_KEY"),
        }),
      );
      expect(Redacted.value(values.key)).toBe("key & more");
      expect(values).toMatchObject({
        empty: "",
        last: "last",
        gone: Option.none(),
        nested: Option.none(),
      });
      expect(process.env.API_KEY).toBeUndefined();
      // It only reads, and only what it returns.
      expect(w.count("ListSecrets")).toBe(4);
      expect(w.count("GetSecretValue")).toBe(3);
    }),
  );
  it(
    "leaves the last word to the environment, like every source of Alchemy",
    inCloud(async (w) => {
      await seed(w, { "shop/API_KEY": "from KMS", "shop/OTHER": "from KMS" });
      const both = Config.all([Config.String("API_KEY"), Config.String("OTHER")]);
      const environment = { ...w.accountEnvironment, OTHER: "from env" };
      expect(await load(w, { prefix: "shop/" }, both, environment)).toEqual([
        "from KMS",
        "from env",
      ]);
    }),
  );
  it(
    "fails with the name and the code of each secret that it cannot read, and not its value",
    inCloud(async (w) => {
      await seed(w, { "shop/A": "s3cret", "shop/B": "s3cret", "shop/C": "s3cret" });
      const code = "Forbidden.NoPermission";
      w.cloud.faults.set("GetSecretValue", [undefined, { status: 403, code }]);
      const failed = await load(w, { prefix: "shop/" }, Config.String("A")).then(
        () => "loaded",
        (e: unknown) => String(e),
      );
      expect(failed).toMatch(
        /could not read 1 secrets under 'shop\/': shop\/[ABC] \(Forbidden\.NoPermission\)/,
      );
      expect(failed).not.toContain("s3cret");
    }),
  );
  it(
    "fails when the list does, or ends before its last item",
    inCloud(async (w) => {
      await seed(w, { "shop/A": "a" });
      const loading = () => load(w, { prefix: "shop/" }, Config.String("A"));
      w.cloud.faults.set("ListSecrets", [{ status: 403, code: "Forbidden.NoPermission" }]);
      await expect(loading()).rejects.toThrow(
        /could not list the secrets under 'shop\/' \(Forbidden\.NoPermission\)/,
      );
      w.cloud.services.settings.pageSize = 0;
      await expect(loading()).rejects.toThrow(/could not list the secrets/);
      expect(w.cloud.actions).not.toContain("GetSecretValue");
    }),
  );
  it(
    "says what is missing without a login",
    inCloud(async (w) => {
      await expect(load(w, { prefix: "shop/" }, Config.String("A"), {})).rejects.toThrow(
        /ALIBABA_CLOUD_ACCESS_KEY_ID/,
      );
      expect(w.cloud.actions).toEqual([]);
    }),
  );
});
