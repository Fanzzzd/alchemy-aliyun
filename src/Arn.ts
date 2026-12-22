import { invalid } from "./Errors.js";

/** The five fields of an Alibaba Cloud resource name, `acs:<service>:<region>:<account>:<resource>`. */
export interface AcsArn {
  /** Service code in RAM policies, e.g. `oss`, `fc` or `ram`. */
  service: string;
  /** Region, `*`, or empty for a global service. */
  region: string;
  /** Account ID, `*`, or empty. */
  accountId: string;
  /** Service-specific resource path, e.g. `functions/api`. It may contain colons. */
  resource: string;
}
const fields = {
  service: /^(?:\*|[a-z0-9][a-z0-9-]*)$/i,
  region: /^[a-z0-9*?-]*$/i,
  accountId: /^[a-z0-9*?-]*$/i,
  // oxlint-disable-next-line no-control-regex -- control characters are what this rejects
  resource: /^[^\u0000-\u001f\u007f]+$/,
} satisfies Record<keyof AcsArn, RegExp>;
const names = ["service", "region", "accountId", "resource"] as const;

function split(arn: string): AcsArn | undefined {
  const [scheme, service, region, accountId, ...rest] = arn.split(":");
  if (scheme !== "acs" || !rest.length) return;
  const parts = { service, region, accountId, resource: rest.join(":") };
  return names.every((name) => fields[name].test(parts[name])) ? parts : undefined;
}

/** Whether `value` has the shape of an ACS resource name. Wildcards are allowed. */
export const isAcsArn = (value: string): boolean => split(value) !== undefined;

/** Split an ACS resource name into its fields. Throws `AliyunValidationError` when it is malformed. */
export function parseAcsArn(arn: string): AcsArn {
  const parts = split(arn);
  if (!parts) throw invalid("Malformed ACS resource name: " + JSON.stringify(arn));
  return parts;
}

/**
 * Build an ACS resource name. Omitted `region` and `accountId` stay empty, as
 * global services expect. Throws `AliyunValidationError` for an invalid field.
 */
export function acsArn({
  service,
  region = "",
  accountId = "",
  resource,
}: Pick<AcsArn, "service" | "resource"> & Partial<AcsArn>): string {
  const parts = { service, region, accountId, resource };
  for (const name of names)
    if (!fields[name].test(parts[name]))
      throw invalid(`Invalid ACS resource name ${name}: ${JSON.stringify(parts[name])}`);
  return ["acs", service, region, accountId, resource].join(":");
}

const regional = (service: string) => (region: string, accountId: string, resource: string) =>
  acsArn({ service, region, accountId, resource });

/**
 * An OSS bucket, or with `key` its objects: `ossArn("logs")` is
 * `acs:oss:*:*:logs` and `ossArn("logs", "*")` is `acs:oss:*:*:logs/*`.
 * Bucket names are global, so region and account stay wildcards.
 */
export const ossArn = (bucket: string, key?: string) =>
  acsArn({
    service: "oss",
    region: "*",
    accountId: "*",
    resource: key === undefined ? bucket : bucket + "/" + key,
  });
/** Function Compute, e.g. `functions/<name>` or `custom-domains/<domain>`. */
export const fcArn = regional("fc");
/** RAM, e.g. `role/<name>`, `user/<name>` or `policy/<name>`. RAM has no region. */
export const ramArn = (accountId: string, resource: string) =>
  acsArn({ service: "ram", accountId, resource });
/** Key Management Service, e.g. `key/<id>` or `secret/<name>`. */
export const kmsArn = regional("kms");
/** Message Service, e.g. `/queues/<name>` or `/topics/<name>`. */
export const mnsArn = regional("mns");
/** Simple Log Service, e.g. `project/<name>/logstore/<name>`. Its service code is `log`. */
export const slsArn = regional("log");
/** ApsaraDB RDS, e.g. `dbinstance/<id>`. */
export const rdsArn = regional("rds");
/** Tair, the Redis-compatible KVStore, e.g. `instance/<id>`. Its service code is `kvstore`. */
export const kvstoreArn = regional("kvstore");
/** Container Registry, e.g. `repository/<instance>/<namespace>/<name>`. */
export const crArn = regional("cr");
/** Alibaba Cloud DNS, e.g. `domain/<name>`. AliDNS has no region. */
export const alidnsArn = (accountId: string, resource: string) =>
  acsArn({ service: "alidns", accountId, resource });
/** Virtual Private Cloud, e.g. `vpc/<id>`, `eip/<id>` or `natgateway/<id>`. */
export const vpcArn = regional("vpc");
/** Elastic Compute Service, e.g. `securitygroup/<id>`. */
export const ecsArn = regional("ecs");
