import type { Input } from "alchemy/Input";
import { Effect, Redacted } from "effect";
import { z } from "zod";
import { kmsArn } from "../Arn.js";
import { attribute, labelOf } from "../BindingSupport.js";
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
  /** Its ID. With an alias, also give the `arn` of the key, which is what RAM looks at. */
  keyId: string;
  /** @default the ambient region */
  region?: string;
  /** Its ACS resource name. Without it a grant covers this ID in any region and account. */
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

/** A secret outside the stack, or one a running function knows by name. */
export interface SecretRef {
  secretName: string;
  /** @default the ambient region */
  region?: string;
  /** Its ACS resource name. Without it a grant covers this name in any region and account. */
  arn?: string;
}
/** What a binding for secret values works on. */
export type SecretTarget = Secret | SecretRef;
export const secretLabel = (secret: SecretTarget) =>
  labelOf<SecretRef>(secret, (ref) => ref.arn ?? ref.secretName);
export const secretArn = (secret: SecretTarget): Input<string> =>
  secret.arn ?? kmsArn("*", "*", "secret/" + String(secret.secretName));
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
