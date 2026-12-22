import { refreshHint } from "alchemy/Auth/AuthProvider";
import { SuppressMissingProviderConfig } from "alchemy/Auth/Profile";
import { resolveProviderConfig } from "alchemy/Auth/Resolve";
import { logLoadedKeys } from "alchemy/Secrets/Log";
import {
  CredentialsConfig,
  resolveSecretsOption,
  type SecretsLayer,
  type SecretsOption,
} from "alchemy/Secrets/Provider";
import { UserFacingError } from "alchemy/UserFacingError";
import { type Cause, ConfigProvider, Data, Effect } from "effect";
import type { Pipeable } from "effect/Pipeable";
import { HttpClient } from "effect/http/HttpClient";
import { z } from "zod";
import { AliyunAuth, type Credentials } from "./AuthProvider.js";
import { DEFAULT_ALIYUN_REGION, type AliyunRegion } from "./Region.js";
import { pages, secretValueSchema } from "./KMS/api.js";
import { connect } from "./Protocol/connect.js";

export interface AliyunSecretsOptions {
  /**
   * How the names of the secrets to load start, e.g. `"my-app/prod/"`. The secret
   * `my-app/prod/API_KEY` becomes the config key `API_KEY`. A name with another `/`
   * after the prefix is nested and skipped.
   */
  prefix: string;
  /** @default the region of the credentials */
  region?: AliyunRegion;
}
interface AliyunSecretsFailure {
  readonly prefix: string;
  /** Secrets that could not be read, with the code of the failure. Empty when the list failed. */
  readonly failures: readonly { readonly secretName: string; readonly code: string }[];
  /** What the list failed with. */
  readonly code?: string;
  /** Set when the credentials come from a stored Alchemy profile. */
  readonly profileName?: string;
}
// The types of the base classes are written out, or `any` would be part of the exported ones.
const SecretsError: new (
  failure: AliyunSecretsFailure,
) => Cause.YieldableError & { readonly _tag: "AliyunSecretsError" } & AliyunSecretsFailure =
  Data.TaggedError("AliyunSecretsError")<AliyunSecretsFailure>;
/** Secrets Manager could not serve the secrets of a stack. */
export class AliyunSecretsError extends SecretsError {
  readonly [UserFacingError] = true;
  override get message() {
    const { prefix, failures, code, profileName } = this;
    const login = profileName
      ? refreshHint("Aliyun", profileName)
      : "Check the Alibaba Cloud credentials in the environment.";
    const names = failures.map((f) => `${f.secretName} (${f.code})`).join(", ");
    return failures.length
      ? `KMS Secrets Manager could not read ${failures.length} secrets under '${prefix}': ${names}. The login needs kms:GetSecretValue on each of them, and kms:Decrypt on their keys. ${login}`
      : `KMS Secrets Manager could not list the secrets under '${prefix}' (${code}). The login needs kms:ListSecrets. ${login}`;
  }
}
/** The login the resources of the stack use: the environment, or else the selected profile. */
const login = Effect.gen(function* () {
  const { resolve, profileName } = yield* resolveProviderConfig<{ method: string }, Credentials>(
    "Aliyun",
  ).pipe(Effect.provide(AliyunAuth));
  return { credentials: yield* resolve, profileName };
}).pipe(Effect.provide(CredentialsConfig));

const listed = z.object({
  TotalCount: z.number(),
  SecretList: z.object({
    Secret: z
      .array(z.object({ SecretName: z.string(), PlannedDeleteTime: z.string().nullish() }))
      .default([]),
  }),
});
/** The code of a failed call. The message may name what was asked for, so it stays out. */
const codeOf = (error: { _tag: string; code?: string }) => error.code ?? error._tag;
const download = Effect.fn("Aliyun.Secrets")(function* (options: AliyunSecretsOptions) {
  const { prefix } = options;
  const { credentials, profileName } = yield* login;
  const failed = (details: Pick<AliyunSecretsError, "failures" | "code">) =>
    new AliyunSecretsError({ prefix, profileName, ...details });
  const c = yield* connect(
    yield* HttpClient,
    credentials,
    options.region ?? credentials.region ?? DEFAULT_ALIYUN_REGION,
  );
  const secrets = yield* pages(
    (page) => c.rpc("kms", "ListSecrets", page, listed),
    (page) => page.SecretList.Secret,
  ).pipe(Effect.mapError((e) => failed({ failures: [], code: codeOf(e) })));
  const wanted = secrets.flatMap(({ SecretName: secretName, PlannedDeleteTime }) => {
    const key = secretName.startsWith(prefix) ? secretName.slice(prefix.length) : "";
    // KMS does not serve a secret that waits for its deletion.
    return key && !key.includes("/") && !PlannedDeleteTime ? [{ key, secretName }] : [];
  });
  const [values, failures] = yield* Effect.partition(
    wanted,
    ({ key, secretName }) =>
      c.rpc("kms", "GetSecretValue", { SecretName: secretName }, secretValueSchema).pipe(
        Effect.map((value) => ({ key, value })),
        Effect.mapError((e) => ({ secretName, code: codeOf(e) })),
      ),
    { concurrency: 8 },
  );
  // Without this, a secret that cannot be read would silently fall back to an earlier source.
  if (failures.length) return yield* failed({ failures });
  const env: Record<string, string> = Object.create(null);
  for (const { key, value } of values)
    // A config value is text.
    if (value.SecretDataType === "text") env[key] = value.SecretData;
  return env;
});

const TAG = "alchemy/SecretProvider::Aliyun";
type Entry = { readonly layer: SecretsLayer };
const SecretsEntry: new (entry: Entry) => { readonly _tag: typeof TAG } & Entry & Pipeable =
  Data.TaggedClass(TAG)<Entry>;
/** A `secrets` entry of a stack that loads secrets from KMS Secrets Manager. */
export class AliyunSecretsProvider extends SecretsEntry {}
/**
 * Load the secrets under a name prefix from KMS Secrets Manager into the config of a
 * stack, without touching `process.env`. It uses the login of the stack's resources,
 * which needs `kms:ListSecrets`, and `kms:GetSecretValue` on each secret. A secret it
 * may not read fails the load.
 *
 * ```ts
 * secrets: [
 *   Aliyun.Secrets(({ stage }) => ({ prefix: `my-app/${stage}/` })),
 * ]
 * ```
 *
 * A variable of the shell wins over a secret of the same name, as with every source of
 * Alchemy. It only reads. Create the secrets with `Aliyun.KMS.Secret` in another stack,
 * or by hand.
 */
export const Secrets = (options: SecretsOption<AliyunSecretsOptions>) =>
  new AliyunSecretsProvider({
    layer: ConfigProvider.layerAdd(
      Effect.gen(function* () {
        // Alchemy builds the layers of a stack without a login to find out which logins it needs.
        if (yield* SuppressMissingProviderConfig) return ConfigProvider.fromEnv({ env: {} });
        const resolved = yield* resolveSecretsOption(options);
        const env = yield* download(resolved);
        yield* logLoadedKeys(`KMS Secrets Manager (prefix '${resolved.prefix}')`, Object.keys(env));
        return ConfigProvider.fromEnv({ env, preserveEmptyStrings: true });
      }),
      { asPrimary: true },
    ),
  });
