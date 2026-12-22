import type { Input } from "alchemy/Input";
import { isResource } from "alchemy/Resource";
import { Effect, Redacted } from "effect";
import { z } from "zod";
import { acsArn, kmsArn, parseAcsArn } from "../Arn.js";
import { attribute, labelOf, mapInputs } from "../BindingSupport.js";
import { invalid, type AliyunError } from "../Errors.js";
import type { Key } from "./Key.js";
import type { Secret } from "./Secret.js";

/** Read every page of a list. KMS numbers its pages and says how many items there are. */
export const pages = Effect.fn(function* <Page extends { TotalCount: number }, Item>(
  request: (page: { PageNumber: number; PageSize: number }) => Effect.Effect<Page, AliyunError>,
  itemsOf: (page: Page) => readonly Item[],
) {
  const all: Item[] = [];
  for (let page = 1; ; page++) {
    const answer = yield* request({ PageNumber: page, PageSize: 100 });
    const items = itemsOf(answer);
    all.push(...items);
    if (all.length >= answer.TotalCount) return all;
    // The rest has to be somewhere. A list that ends early would hide it.
    if (!items.length) return yield* invalid("A list of KMS ended before its last item");
  }
});

/** A key outside the stack, or one a running function knows by ID. */
export interface KeyRef {
  /**
   * Its ID, or its ACS resource name. With an alias, also give the `arn` of the key. RAM
   * looks at that, and {@link Decrypt} needs it to know the key.
   */
  keyId: string;
  /** @default the ambient region */
  region?: string;
  /**
   * Its ACS resource name, `acs:kms:<region>:<account>:key/<id>`. Without it a grant covers
   * this ID in any region and account. {@link Decrypt} takes no other text, and no other
   * key than the one in `keyId`.
   */
  arn?: string;
}
/** What a cryptographic binding works on. */
export type KeyTarget = Key | KeyRef;
export const keyLabel = (key: KeyTarget) => labelOf<KeyRef>(key, (ref) => ref.arn ?? ref.keyId);
export const keyArn = (key: KeyTarget): Input<string> =>
  key.arn ?? kmsArn("*", "*", "key/" + String(key.keyId));
/** Read a key's ID and region at request time. */
export const locateKey = Effect.fn(function* (key: KeyTarget) {
  const keyId = yield* attribute<string>(key.keyId);
  const region = yield* attribute<string | undefined>(key.region);
  return Effect.all({ keyId, region });
});

/** The ACS resource name of one key, as KMS writes it. */
const KEY_ARN = /^acs:kms:[\w-]+:\d+:key\/([\w-]+)$/;
/** An alias, or its ACS resource name. Either can stand for another key tomorrow. */
const ALIAS = /^(acs:kms:[\w-]+:\d+:)?alias\/./;
/** The ID in the ID or the ACS resource name of a key. An alias has none. */
const idOf = (key: string) => KEY_ARN.exec(key)?.[1] ?? /^[\w-]+$/.exec(key)?.[0];
/** Whether two of these are the same key. */
export const isSameKey = (a: string, b: string) => idOf(a) !== undefined && idOf(a) === idOf(b);
/** Read at request time which key a target is, to compare it with the one in an answer. */
export const identifyKey = Effect.fn(function* (key: KeyTarget) {
  const target = Effect.all({
    keyId: yield* attribute<string>(key.keyId),
    arn: yield* attribute<string | undefined>(isResource(key) ? undefined : key.arn),
  });
  return Effect.gen(function* () {
    const { keyId, arn } = yield* target;
    const id = idOf(keyId);
    if (arn === undefined)
      return (
        id ??
        (yield* invalid(`${keyId} does not tell which key it is. Also give the arn of the key`))
      );
    const granted = KEY_ARN.exec(arn)?.[1];
    if (granted === undefined)
      return yield* invalid(
        `${JSON.stringify(arn)} is not the arn of a key, which is acs:kms:<region>:<account>:key/<id>`,
      );
    // Only KMS knows the key of an alias, but not every arn is in the same place.
    const alias = ALIAS.exec(keyId);
    const agree = alias ? arn.startsWith(alias[1] ?? "") : keyId === arn || keyId === granted;
    if (!agree) return yield* invalid(`The keyId ${keyId} and the arn ${arn} are not the same key`);
    return granted;
  });
});

/** A secret outside the stack, or one a running function knows by name. */
export interface SecretRef {
  secretName: string;
  /** @default the ambient region */
  region?: string;
  /** Its ACS resource name. Without it a grant covers this name in any region and account. */
  arn?: string;
  /**
   * The ID of the key that encrypts it, if that is one of yours. KMS then checks the
   * permissions on that key too, so a binding also asks for them.
   */
  encryptionKeyId?: string;
}
/** What a binding for secret values works on. */
export type SecretTarget = Secret | SecretRef;
export const secretLabel = (secret: SecretTarget) =>
  labelOf<SecretRef>(secret, (ref) =>
    [ref.arn ?? ref.secretName, ...(hasOwnKey(ref) ? [ref.encryptionKeyId] : [])].join(" with "),
  );
export const secretArn = (secret: SecretTarget): Input<string> =>
  secret.arn ?? kmsArn("*", "*", "secret/" + String(secret.secretName));
/**
 * Whether a secret declares a key of its own. For any other secret KMS checks nothing but
 * the permission on the secret.
 */
export const hasOwnKey = (secret: SecretTarget): boolean => {
  if (isResource(secret)) return Boolean(secret.Props?.encryptionKeyId);
  return typeof secret.encryptionKeyId === "string" && secret.encryptionKeyId !== "";
};
/** The key of such a secret, which is in the region and account of the secret. */
export const secretKeyArn = (secret: SecretTarget): Input<string> =>
  mapInputs(secretArn(secret), secret.encryptionKeyId, (arn, key) =>
    acsArn({ ...parseAcsArn(arn), resource: "key/" + (idOf(String(key)) ?? key) }),
  );
/** Read a secret's name and region at request time. */
export const locateSecret = Effect.fn(function* (secret: SecretTarget) {
  const secretName = yield* attribute<string>(secret.secretName);
  const region = yield* attribute<string | undefined>(secret.region);
  return Effect.all({ secretName, region });
});

/** The encryption context as KMS takes it. */
export const contextOf = (context: Record<string, string> | undefined) =>
  context && JSON.stringify(context);
/** Bytes that nobody should print, base64 encoded in the answer. */
export const bytesSchema = z
  .base64()
  .transform((text) => Redacted.make(new Uint8Array(Buffer.from(text, "base64"))));
export const secretValueSchema = z.object({
  SecretData: z.string(),
  SecretDataType: z.enum(["text", "binary"]),
  VersionId: z.string(),
  VersionStages: z.object({ VersionStage: z.array(z.string()) }),
});
