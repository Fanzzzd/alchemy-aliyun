import {
  makeStoredAuthProvider,
  storedSecret,
  storedValueText,
} from "alchemy/Auth/StoredAuthProvider";
import * as Env from "alchemy/Auth/Env";
import { Effect, Redacted } from "effect";
import { DEFAULT_ALIYUN_REGION, type AliyunRegion } from "./Region.js";
export interface Credentials {
  accessKeyId: string;
  accessKeySecret: Redacted.Redacted<string>;
  securityToken?: Redacted.Redacted<string>;
  region?: AliyunRegion;
  accountId?: string;
  endpointOverride?: string;
}
export function normalizeCredentials(config: Credentials): Credentials {
  const token = config.securityToken && Redacted.value(config.securityToken).trim();
  return {
    ...config,
    accessKeyId: config.accessKeyId.trim(),
    accessKeySecret: Redacted.make(Redacted.value(config.accessKeySecret).trim()),
    accountId: config.accountId?.trim() || undefined,
    region: config.region?.trim() || DEFAULT_ALIYUN_REGION,
    endpointOverride: config.endpointOverride?.trim() || undefined,
    securityToken: token ? Redacted.make(token) : undefined,
  };
}
const fields = [
  "ACCESS_KEY_ID",
  "ACCESS_KEY_SECRET",
  "SECURITY_TOKEN",
  "REGION_ID",
  "ACCOUNT_ID",
  "ENDPOINT_OVERRIDE",
].map((key, i) => ({
  name: "ALIBABA_CLOUD_" + key,
  label: key,
  secret: i === 1 || i === 2,
  optional: i > 1,
}));
export const { layer: AliyunAuth, storedSchema: AliyunStoredCredentials } =
  makeStoredAuthProvider<Credentials>({
    provider: "Aliyun",
    fields,
    environment: fields.map(({ name, secret, optional }) => ({
      name,
      secret,
      required: !optional,
    })),
    readEnvironment: Effect.all({
      accessKeyId: Env.getEnvRequired("ALIBABA_CLOUD_ACCESS_KEY_ID"),
      accessKeySecret: Env.getEnvRedactedRequired("ALIBABA_CLOUD_ACCESS_KEY_SECRET"),
      securityToken: Env.getEnvRedacted("ALIBABA_CLOUD_SECURITY_TOKEN"),
      accountId: Env.getEnv("ALIBABA_CLOUD_ACCOUNT_ID"),
      region: Env.getEnv("ALIBABA_CLOUD_REGION_ID"),
      endpointOverride: Env.getEnv("ALIBABA_CLOUD_ENDPOINT_OVERRIDE"),
    }).pipe(Effect.map(normalizeCredentials)),
    toResolved: (v) =>
      normalizeCredentials({
        accessKeyId: storedValueText(v.ALIBABA_CLOUD_ACCESS_KEY_ID) ?? "",
        accessKeySecret: storedSecret(v.ALIBABA_CLOUD_ACCESS_KEY_SECRET) ?? Redacted.make(""),
        securityToken: storedSecret(v.ALIBABA_CLOUD_SECURITY_TOKEN),
        region: storedValueText(v.ALIBABA_CLOUD_REGION_ID),
        accountId: storedValueText(v.ALIBABA_CLOUD_ACCOUNT_ID),
        endpointOverride: storedValueText(v.ALIBABA_CLOUD_ENDPOINT_OVERRIDE),
      }),
  });
