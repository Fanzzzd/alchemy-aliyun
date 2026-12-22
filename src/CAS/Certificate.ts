import { randomUUID } from "node:crypto";
import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { Resource } from "alchemy/Resource";
import { Effect, Redacted } from "effect";
import { z } from "zod";
import { invalid } from "../Errors.js";
import { makingRoom, optional, physical, provider, replacement } from "../Lifecycle.js";
import { readBack } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";

export interface CertificateProps {
  /**
   * Up to 63 characters. Names are unique in an account, so with a name of your own a
   * new certificate waits until the old one is deleted. Changing it replaces the
   * certificate. @default generated
   */
  certName?: string;
  /** The certificate and its chain, PEM encoded. Changing it replaces the certificate. */
  certificate: string;
  /** The private key, PEM encoded. Changing it replaces the certificate. */
  privateKey: Redacted.Redacted<string>;
}
export interface CertificateAttributes {
  certificateId: number;
  certName: string;
  certificate: string;
  /** State keeps it sealed. */
  privateKey: Redacted.Redacted<string>;
  /** Names covered by the certificate. */
  domains: string[];
  /** The last day it is valid, as CAS writes it. */
  endDate: string;
}
/**
 * A certificate of your own in Certificate Management Service. It is global and does
 * not change once it is there. An `Aliyun.FC.CustomDomain` takes it as `certConfig`.
 */
export type Certificate = Resource<
  "Aliyun.CAS.Certificate",
  CertificateProps,
  CertificateAttributes
>;
export const Certificate = Resource<Certificate>("Aliyun.CAS.Certificate");

const detail = z.object({
  Id: z.number(),
  Name: z.string(),
  Cert: z.string(),
  Key: z.string(),
  Common: z.string().nullish(),
  Sans: z.string().nullish(),
  EndDate: z.string().nullish(),
});
const get = Effect.fn(function* (c: Client, certificateId: number) {
  const row = yield* optional(
    c.rpc("cas", "GetUserCertificateDetail", { CertId: certificateId }, detail),
  );
  if (!row) return;
  const names = row.Sans?.split(",") ?? [row.Common ?? ""];
  return {
    certificateId: row.Id,
    certName: row.Name,
    certificate: row.Cert,
    privateKey: Redacted.make(row.Key),
    domains: names.map((name) => name.trim()).filter(Boolean),
    endDate: row.EndDate ?? "",
  };
});
const listed = z.object({
  TotalCount: z.number(),
  CertificateOrderList: z
    .array(z.object({ CertificateId: z.number().nullish(), Name: z.string().nullish() }))
    .default([]),
});
/** Find a certificate by its name. The keyword of the API only matches domains and IDs. */
const find = Effect.fn(function* (c: Client, certName: string) {
  let seen = 0;
  for (let page = 1; ; page++) {
    const { TotalCount, CertificateOrderList: rows } = yield* c.rpc(
      "cas",
      "ListUserCertificateOrder",
      { OrderType: "UPLOAD", CurrentPage: page, ShowSize: 50 },
      listed,
    );
    const row = rows.find((r) => r.Name === certName);
    if (row?.CertificateId) return yield* get(c, row.CertificateId);
    seen += rows.length;
    if (seen >= TotalCount) return;
    // The rest has to be somewhere. A list that ends early would hide it.
    if (!rows.length) return yield* invalid("ListUserCertificateOrder ended before its last item");
  }
});
/** Compare PEM texts. CAS may change how the lines break. */
const samePem = (a: string, b: string) => a.replace(/\s+/g, "") === b.replace(/\s+/g, "");
const remove = (c: Client, certificateId: number) =>
  optional(c.rpc("cas", "DeleteUserCertificate", { CertId: certificateId }, z.unknown())).pipe(
    Effect.asVoid,
  );
export const certificateProvider = provider(Certificate, (client) => ({
  stables: ["certificateId", "certName", "certificate", "privateKey", "domains", "endDate"],
  diff: ({ olds, news, output }) =>
    replacement<CertificateProps>({ client, olds, news, output }, [
      "certName",
      "certificate",
      "privateKey",
    ]).pipe(
      Effect.flatMap((diff) => makingRoom(diff, { client, olds, news, output }, ["certName"])),
    ),
  read: ({ output, olds, previous }) =>
    Effect.gen(function* () {
      const c = yield* client();
      if (output) return yield* get(c, output.certificateId);
      if (!olds?.certName) return;
      const live = yield* find(c, olds.certName);
      return live && unownedUnlessPrevious(live, previous, "certificateId");
    }),
  reconcile: ({ id, instanceId, news, output }) =>
    Effect.gen(function* () {
      const c = yield* client();
      const { certificate, privateKey } = news;
      const certName = output?.certName ?? (yield* physical(id, instanceId, news.certName));
      if (!/^.{1,63}$/s.test(certName))
        return yield* invalid("A certificate name has 1 to 63 characters");
      const same = (live: CertificateAttributes) =>
        samePem(live.certificate, certificate) &&
        samePem(Redacted.value(live.privateKey), Redacted.value(privateKey));
      // A create that failed halfway leaves a certificate that state does not know yet.
      const live = output ? yield* get(c, output.certificateId) : yield* find(c, certName);
      if (live && same(live)) return live;
      // CAS does not change contents, so this certificate has to go. State or `--adopt`
      // says that it belongs to the stack. A name alone does not.
      if (live && !output)
        return yield* invalid(
          `CAS certificate ${certName} exists with other contents. Use another name, or deploy with --adopt to replace it`,
        );
      if (live) yield* remove(c, live.certificateId);
      const { CertId } = yield* c.rpc(
        "cas",
        "UploadUserCertificate",
        {
          Name: certName,
          Cert: certificate,
          Key: Redacted.value(privateKey),
          // The same token on every attempt keeps a repeated request from failing on the name.
          ClientToken: randomUUID(),
        },
        z.object({ CertId: z.number() }),
      );
      return yield* readBack(c, "CAS certificate " + certName, get(c, CertId));
    }),
  delete: ({ output }) => client().pipe(Effect.flatMap((c) => remove(c, output.certificateId))),
}));
