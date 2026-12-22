import { randomUUID } from "node:crypto";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import type { Diff } from "alchemy/Diff";
import { Resource } from "alchemy/Resource";
import { Effect, Redacted } from "effect";
import { z } from "zod";
import { invalid } from "../Errors.js";
import { makingRoom, optional, physical, provider, replacement } from "../Lifecycle.js";
import { readBack } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";
import type { AliyunRegion } from "../Region.js";
import { secretValueSchema } from "./api.js";

/** Whether a value is text or base64 encoded bytes. */
export type SecretDataType = "text" | "binary";
export interface SecretProps {
  /** 1 to 192 letters, digits or `_/+=.@-`. Changing it replaces the secret. @default generated */
  secretName?: string;
  /** Changing it replaces the secret. @default the region of the credentials */
  region?: AliyunRegion;
  /** The value. A change adds a version, and the one before stays readable as `ACSPrevious`. */
  secretData: Redacted.Redacted<string>;
  /** `binary` data is base64 encoded. @default "text" */
  secretDataType?: SecretDataType;
  description?: string;
  /** The key that encrypts the value. Changing it replaces the secret. @default a key KMS manages */
  encryptionKeyId?: string;
  /** The KMS instance that holds the secret. Changing it replaces the secret. @default the shared default */
  dkmsInstanceId?: string;
  /** Days in which a deleted secret can be restored, from 7 to 30. @default 30 */
  recoveryWindowInDays?: number;
  /**
   * Delete the secret for good at once, which also frees its name.
   * `recoveryWindowInDays` then has no effect. Another key with the same name needs
   * this from an earlier deployment. @default false
   */
  forceDeleteWithoutRecovery?: boolean;
}
export interface SecretAttributes {
  secretName: string;
  arn: string;
  region: string;
  description: string;
  encryptionKeyId?: string;
  dkmsInstanceId?: string;
}
/**
 * A secret of KMS Secrets Manager. The deployment writes the value, and a function
 * reads it with {@link GetSecretValue}. Attributes never contain the value.
 */
export type Secret = Resource<"Aliyun.KMS.Secret", SecretProps, SecretAttributes>;
export const Secret = Resource<Secret>("Aliyun.KMS.Secret");

const described = z.object({
  SecretName: z.string(),
  Arn: z.string(),
  Description: z.string().nullish(),
  EncryptionKeyId: z.string().nullish(),
  DKMSInstanceId: z.string().nullish(),
  PlannedDeleteTime: z.string().nullish(),
});
const describe = (c: Client, secretName: string) =>
  optional(c.rpc("kms", "DescribeSecret", { SecretName: secretName }, described));
const attributesOf = (c: Client, row: z.infer<typeof described>): SecretAttributes => ({
  secretName: row.SecretName,
  arn: row.Arn,
  region: c.region,
  description: row.Description ?? "",
  ...(row.EncryptionKeyId ? { encryptionKeyId: row.EncryptionKeyId } : {}),
  ...(row.DKMSInstanceId ? { dkmsInstanceId: row.DKMSInstanceId } : {}),
});
export const secretProvider = provider(Secret, (client) => ({
  stables: ["secretName", "arn", "region", "encryptionKeyId", "dkmsInstanceId"],
  diff: ({ olds, news, output }) =>
    Effect.gen(function* () {
      const change = { client, olds, news, output };
      const changed = yield* replacement<SecretProps>(change, [
        "secretName",
        "encryptionKeyId",
        "dkmsInstanceId",
      ]);
      // Without its key in the props KMS manages one, and bindings ask for no key.
      const next: unknown = Reflect.get(news, "encryptionKeyId");
      const dropped = Boolean(output?.encryptionKeyId && olds.encryptionKeyId) && !next;
      const replaced = dropped ? ({ action: "replace" } satisfies Diff) : changed;
      const diff = yield* makingRoom(replaced, change, ["secretName"]);
      if (diff?.action !== "replace" || !diff.deleteFirst) return diff;
      if (olds.forceDeleteWithoutRecovery === true) return diff;
      return yield* invalid(
        `KMS secret ${output?.secretName ?? olds.secretName} would keep its name for days after its deletion, so another key or instance needs another name. To reuse the name, deploy forceDeleteWithoutRecovery: true first`,
      );
    }),
  read: ({ output, olds, previous }) =>
    Effect.gen(function* () {
      const name = output?.secretName ?? olds?.secretName;
      if (!name) return;
      const c = yield* client(output?.region ?? olds?.region);
      const row = yield* describe(c, name);
      if (!row) return;
      const live = attributesOf(c, row);
      return output ? live : unownedUnlessPrevious(live, previous, "arn");
    }),
  reconcile: ({ id, instanceId, news, output }) =>
    Effect.gen(function* () {
      const { description = "", secretDataType = "text", recoveryWindowInDays = 30 } = news;
      if (!(recoveryWindowInDays >= 7 && recoveryWindowInDays <= 30))
        return yield* invalid("recoveryWindowInDays must be between 7 and 30");
      const c = yield* client(news.region);
      const secretName = output?.secretName ?? (yield* physical(id, instanceId, news.secretName));
      if (!/^(?!acs\/)[\w/+=.@-]{1,192}$/.test(secretName))
        return yield* invalid(
          "A secret name is 1 to 192 letters, digits or _/+=.@- and does not start with acs/",
        );
      const secret = { SecretName: secretName };
      const version = () => ({
        // Not a digest of the value, which would tell a short one.
        VersionId: randomUUID(),
        SecretData: Redacted.value(news.secretData),
        SecretDataType: secretDataType,
      });
      // A create that failed halfway leaves a secret that state does not know yet.
      const live = yield* describe(c, secretName);
      if (!live)
        yield* c.rpc(
          "kms",
          "CreateSecret",
          {
            ...secret,
            ...version(),
            Description: description,
            EncryptionKeyId: news.encryptionKeyId,
            DKMSInstanceId: news.dkmsInstanceId,
          },
          z.unknown(),
        );
      else {
        // A replacement with the same name finds the old secret, which waits for its deletion.
        const kept =
          (news.encryptionKeyId && live.EncryptionKeyId !== news.encryptionKeyId) ||
          (news.dkmsInstanceId && live.DKMSInstanceId !== news.dkmsInstanceId);
        if (kept)
          return yield* invalid(
            `KMS secret ${secretName} exists with another key or instance, which cannot change. Use another name, or delete it with forceDeleteWithoutRecovery first`,
          );
        if (live.PlannedDeleteTime) yield* c.rpc("kms", "RestoreSecret", secret, z.unknown());
        const value = yield* c.rpc("kms", "GetSecretValue", secret, secretValueSchema);
        if (
          value.SecretData !== Redacted.value(news.secretData) ||
          value.SecretDataType !== secretDataType
        )
          yield* c.rpc("kms", "PutSecretValue", { ...secret, ...version() }, z.unknown());
        if ((live.Description ?? "") !== description)
          yield* c.rpc("kms", "UpdateSecret", { ...secret, Description: description }, z.unknown());
      }
      const row = yield* readBack(
        c,
        "KMS secret " + secretName,
        describe(c, secretName),
        (now) => !now.PlannedDeleteTime && (now.Description ?? "") === description,
      );
      return attributesOf(c, row);
    }),
  delete: ({ olds, output }) =>
    Effect.gen(function* () {
      const c = yield* client(output.region);
      const live = yield* describe(c, output.secretName);
      // Only `true` deletes for good. Text from an untyped caller does not.
      const force = olds?.forceDeleteWithoutRecovery === true;
      if (!live || (live.PlannedDeleteTime && !force)) return;
      // KMS does not delete a secret again that already waits for its deletion.
      if (live.PlannedDeleteTime)
        yield* c.rpc("kms", "RestoreSecret", { SecretName: output.secretName }, z.unknown());
      yield* optional(
        c.rpc(
          "kms",
          "DeleteSecret",
          {
            SecretName: output.secretName,
            // KMS refuses a recovery window next to a forced deletion.
            ...(force
              ? { ForceDeleteWithoutRecovery: "true" }
              : { RecoveryWindowInDays: olds?.recoveryWindowInDays ?? 30 }),
          },
          z.unknown(),
        ),
      );
    }),
}));
