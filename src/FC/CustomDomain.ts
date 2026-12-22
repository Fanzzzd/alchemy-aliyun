import { Resource } from "alchemy/Resource";
import { Unowned } from "alchemy/AdoptPolicy";
import { Effect, Redacted } from "effect";
import { z } from "zod";
import { provider, optional, replacement } from "../Lifecycle.js";
import type { Client } from "../Protocol/client.js";
import { endpointHost } from "../Region.js";
import { invalid } from "../Errors.js";
const schema = z.object({
  domainName: z.string(),
  protocol: z.enum(["HTTP", "HTTP,HTTPS"]),
  routeConfig: z.object({
    routes: z.array(
      z.object({
        path: z.string(),
        functionName: z.string(),
        qualifier: z.string().nullish(),
        methods: z.array(z.string()).nullish(),
      }),
    ),
  }),
  certConfig: z.object({ certName: z.string().nullish() }).nullish(),
});
export type CustomDomainProps = Omit<z.infer<typeof schema>, "certConfig"> & {
  region?: string;
  /** The certificate for HTTPS. An `Aliyun.CAS.Certificate` fits as it is. */
  certConfig?: {
    certName: string;
    certificate: string;
    privateKey: Redacted.Redacted<string>;
  };
  tlsConfig?: {
    minVersion: string;
    maxVersion?: string;
    cipherSuites?: string[];
  };
  wafConfig?: { enableWAF: boolean };
};
type Attributes = Omit<z.infer<typeof schema>, "certConfig"> & {
  cnameTarget: string;
  region: string;
  certName?: string;
};
/**
 * A domain of your own in front of functions, with its routes and its certificate. Function
 * Compute checks that a CNAME of the domain already leads to `cnameTarget`.
 */
export type CustomDomain = Resource<"Aliyun.FC.CustomDomain", CustomDomainProps, Attributes>;
export const CustomDomain = Resource<CustomDomain>("Aliyun.FC.CustomDomain");
const path = "/custom-domains";
const get = Effect.fn(function* (c: Client, name: string) {
  const result = yield* optional(
    c.fc("GetCustomDomain", "GET", path + "/" + name, undefined, schema),
  );
  if (!result) return;
  const { certConfig, ...rest } = result;
  return {
    ...rest,
    region: c.region,
    cnameTarget: endpointHost.fc(yield* c.accountId, c.region),
    certName: certConfig?.certName ?? undefined,
  };
});
export const domainProvider = provider(CustomDomain, (client) => ({
  stables: ["domainName", "region", "cnameTarget"],
  diff: ({ olds, news, output }) => replacement({ client, olds, news, output }, ["domainName"]),
  read: ({ olds, output }) =>
    Effect.gen(function* () {
      const name = output?.domainName ?? olds.domainName;
      if (!name) return;
      const result = yield* get(yield* client(output?.region ?? olds.region), name);
      return result && !output ? Unowned(result) : result;
    }),
  reconcile: ({ news, output }) =>
    Effect.gen(function* () {
      const { domainName, region, certConfig, ...fields } = news;
      const c = yield* client(region);
      if (news.protocol === "HTTP,HTTPS" && !certConfig)
        return yield* invalid("HTTPS requires a certificate and private key");
      const payload = {
        ...fields,
        certConfig: certConfig && {
          // A certificate resource has more attributes, which FC does not know.
          certName: certConfig.certName,
          certificate: certConfig.certificate,
          privateKey: Redacted.value(certConfig.privateKey),
        },
      };
      if (output)
        yield* c.fc("UpdateCustomDomain", "PUT", path + "/" + domainName, payload, z.unknown());
      else yield* c.fc("CreateCustomDomain", "POST", path, { ...payload, domainName }, z.unknown());
      return (
        (yield* get(c, domainName)) ?? (yield* invalid("Missing FC custom domain after write"))
      );
    }),
  delete: ({ output }) =>
    client(output.region).pipe(
      Effect.flatMap((c) =>
        optional(
          c.fc(
            "DeleteCustomDomain",
            "DELETE",
            path + "/" + output.domainName,
            undefined,
            z.unknown(),
          ),
        ),
      ),
      Effect.asVoid,
    ),
}));
