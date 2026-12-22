import { Resource } from "alchemy/Resource";
import { Unowned } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import { Effect, Redacted } from "effect";
import { z } from "zod";
import { physical, provider, optional, replacement } from "../Lifecycle.js";
import { invalid, poll } from "../Errors.js";
import type { Client } from "../Protocol/client.js";
import { sha256 } from "../Protocol/common.js";
import { endpointHost, type AliyunRegion } from "../Region.js";

type Code =
  | {
      ossBucketName: string;
      ossObjectName: string;
      codeHash?: string;
      crc64Checksum?: string;
    }
  | { zipFile: string | Uint8Array };
export interface FunctionProps {
  functionName?: string;
  region?: AliyunRegion;
  runtime: "custom.debian12" | "nodejs22" | "custom-container";
  handler: string;
  code?: Code;
  cpu?: number;
  memorySize?: number;
  diskSize?: number;
  timeout?: number;
  instanceConcurrency?: number;
  customRuntimeConfig?: {
    command: string[];
    args?: string[];
    port: number;
    healthCheckConfig?: {
      httpGetUrl?: string;
      initialDelaySeconds?: number;
      periodSeconds?: number;
      timeoutSeconds?: number;
      successThreshold?: number;
      failureThreshold?: number;
    };
  };
  customContainerConfig?: {
    image: string;
    command?: string[];
    entrypoint?: string[];
    port?: number;
    accelerationType?: string;
  };
  environmentVariables?: Record<string, string | Redacted.Redacted<string>>;
  vpcConfig?: { vpcId: string; vSwitchIds: string[]; securityGroupId: string };
  internetAccess?: boolean;
  logConfig?: {
    project: string;
    logstore: string;
    enableRequestMetrics?: boolean;
    enableInstanceMetrics?: boolean;
  };
  role?: string;
  tags?: Record<string, string>;
}
const schema = z.object({
  functionName: z.string(),
  functionId: z.string(),
  runtime: z.string(),
  state: z.string(),
  lastUpdateStatus: z.string().nullish(),
  lastModifiedTime: z.string(),
  codeChecksum: z.string().nullish(),
  functionArn: z.string().nullish(),
  memorySize: z.number().nullish(),
  cpu: z.number().nullish(),
  timeout: z.number().nullish(),
});
type Attributes = Omit<z.infer<typeof schema>, "functionArn" | "codeChecksum"> & {
  arn: string;
  region: string;
  codeChecksum: string;
  cnameTarget: string;
};
export type Function = Resource<"Aliyun.FC.Function", FunctionProps, Attributes>;
export const Function = Resource<Function>("Aliyun.FC.Function");
const zip = (s: string | Uint8Array) =>
  typeof s === "string" ? Buffer.from(s, "base64") : Buffer.from(s);
export const codeDigest = (code?: Code) =>
  code &&
  ("zipFile" in code
    ? sha256(zip(code.zipFile))
    : sha256(
        JSON.stringify([code.ossBucketName, code.ossObjectName, code.codeHash, code.crc64Checksum]),
      ));
export const cnameTarget = endpointHost.fc;
const path = "/functions";
const get = Effect.fn(function* (c: Client, name: string) {
  const row = yield* optional(c.fc("GetFunction", "GET", path + "/" + name, undefined, schema));
  if (!row) return;
  const { functionArn, ...rest } = row;
  return {
    ...rest,
    region: c.region,
    cnameTarget: cnameTarget(yield* c.accountId, c.region),
    arn: functionArn ?? `acs:fc:${c.region}:${yield* c.accountId}:functions/${name}`,
    codeChecksum: row.codeChecksum ?? "",
  };
});
export const functionProvider = provider(Function, (client) => ({
  stables: ["functionName", "functionId", "arn", "region", "cnameTarget"],
  diff: ({ olds, news, output }) =>
    Effect.gen(function* () {
      const identity = yield* replacement({ client, olds, news, output }, ["functionName"]);
      if (identity || !isResolved<FunctionProps>(news)) return identity;
      const comparable = (p: FunctionProps) => ({
        ...p,
        region: undefined,
        code: codeDigest(p.code),
      });
      return {
        action: deepEqual(comparable(olds), comparable(news)) ? "noop" : "update",
      } satisfies import("alchemy/Diff").Diff;
    }),
  read: ({ output, olds }) =>
    Effect.gen(function* () {
      const name = output?.functionName ?? olds.functionName;
      if (!name) return;
      const live = yield* get(yield* client(output?.region ?? olds.region), name);
      return live && !output ? Unowned(live) : live;
    }),
  reconcile: ({ id, instanceId, news, olds, output }) =>
    Effect.gen(function* () {
      const { region, functionName, environmentVariables = {}, code, tags = {}, ...fields } = news;
      const c = yield* client(region),
        name = output?.functionName ?? (yield* physical(id, instanceId, functionName));
      if (!/^[a-zA-Z_][\w-]{0,127}$/.test(name)) return yield* invalid("Invalid function name");
      if (news.runtime === "custom-container" ? !news.customContainerConfig : !code)
        return yield* invalid("Supply a container image or function code matching the runtime");
      if (code && "ossBucketName" in code) {
        if (code.codeHash !== undefined && !/^[a-f0-9]{64}$/i.test(code.codeHash))
          return yield* invalid("codeHash must be a hexadecimal SHA-256 digest");
        if (
          code.crc64Checksum !== undefined &&
          (!/^\d{1,20}$/.test(code.crc64Checksum) ||
            BigInt(code.crc64Checksum) > 18446744073709551615n)
        )
          return yield* invalid("crc64Checksum must be a decimal CRC-64 value");
      }
      const labels = Object.entries(tags).map(([Key, Value]) => ({
        Key,
        Value,
      }));
      const payload = {
        ...fields,
        environmentVariables: Object.fromEntries(
          Object.entries(environmentVariables).map(([k, v]) => [
            k,
            Redacted.isRedacted(v) ? Redacted.value(v) : v,
          ]),
        ),
        code:
          code && "zipFile" in code
            ? { zipFile: zip(code.zipFile).toString("base64") }
            : code && {
                ossBucketName: code.ossBucketName,
                ossObjectName: code.ossObjectName,
                checksum: code.crc64Checksum,
              },
      };
      if (output) {
        yield* c.fc("UpdateFunction", "PUT", path + "/" + name, payload, z.unknown());
        const remove = Object.keys(olds?.tags ?? {}).filter((k) => !Object.hasOwn(tags, k));
        if (remove.length)
          yield* c.fc("UntagResources", "DELETE", "/tags-v2", undefined, z.unknown(), {
            ResourceType: "function",
            ResourceId: JSON.stringify([output.arn]),
            TagKey: JSON.stringify(remove),
          });
        if (labels.length)
          yield* c.fc(
            "TagResources",
            "POST",
            "/tags-v2",
            {
              ResourceType: "FUNCTION",
              ResourceId: [output.arn],
              Tag: labels,
            },
            z.unknown(),
          );
      } else
        yield* c.fc(
          "CreateFunction",
          "POST",
          path,
          { ...payload, functionName: name, tags: labels },
          z.unknown(),
        );
      const result = yield* poll(
        "FC function deployment",
        get(c, name),
        (r) => !!r && r.state !== "Pending" && r.lastUpdateStatus !== "InProgress",
      );
      if (!result || result.state === "Failed" || result.lastUpdateStatus === "Failed")
        return yield* invalid("FC function deployment failed");
      return result;
    }),
  delete: ({ output }) =>
    client(output.region).pipe(
      Effect.flatMap((c) =>
        optional(
          c.fc(
            "DeleteFunction",
            "DELETE",
            path + "/" + output.functionName,
            undefined,
            z.unknown(),
          ),
        ),
      ),
      Effect.asVoid,
    ),
}));
