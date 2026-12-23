import { Resource } from "alchemy/Resource";
import { Unowned } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import { envStrings } from "alchemy/RuntimeContext";
import { Effect, Option, Redacted } from "effect";
import { z } from "zod";
import { parseAcsArn, ramArn, slsArn } from "../Arn.js";
import { physical, provider, optional, replacement, withBindings } from "../Lifecycle.js";
import { checked, invalid, poll } from "../Errors.js";
import { whilePropagating } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";
import { sha256 } from "../Protocol/common.js";
import type { RamPolicyStatement } from "../RAM/PolicyDocument.js";
import { endpointHost, type AliyunRegion } from "../Region.js";
import {
  permissionNames,
  policyNameFor,
  removeAllPermissions,
  removePermissions,
  rolePending,
  withPermissions,
  type FunctionPermissions,
} from "./permissions.js";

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
  /**
   * Where the output of the function goes, such as an `Aliyun.SLS.Logstore`:
   *
   * ```ts
   * logConfig: { project: store.projectName, logstore: store.logstoreName }
   * ```
   *
   * Function Compute writes it as the function's role. A role that takes the permissions
   * of bindings, or that Alchemy creates because the function declares none, also gets
   * `log:PostLogStoreLogs` on this logstore. A declared role without bindings stays as it
   * is, so it has to allow that itself.
   */
  logConfig?: {
    project: string;
    logstore: string;
    enableRequestMetrics?: boolean;
    enableInstanceMetrics?: boolean;
  };
  /** ARN of the RAM role the function runs as. Use {@link ramRole} for a role in the stack. */
  role?: string;
  /**
   * The RAM role the function runs as, such as an `Aliyun.RAM.Role`. Bindings
   * put their permissions on it. Without a role, the first binding creates one
   * that only Function Compute may assume.
   */
  ramRole?: { roleName: string; arn: string };
  tags?: Record<string, string>;
}
/** What a binding attaches to a function. */
export interface FunctionBinding {
  policyStatements?: RamPolicyStatement[];
  /** Merged under `environmentVariables`, which wins. */
  env?: Record<string, unknown>;
}
const schema = z.object({
  functionName: z.string(),
  functionId: z.string(),
  runtime: z.string(),
  role: z.string().nullish(),
  state: z.string().nullish(),
  lastUpdateStatus: z.string().nullish(),
  lastModifiedTime: z.string(),
  codeChecksum: z.string().nullish(),
  functionArn: z.string().nullish(),
  memorySize: z.number().nullish(),
  cpu: z.number().nullish(),
  timeout: z.number().nullish(),
});
type Attributes = Omit<
  z.infer<typeof schema>,
  "functionArn" | "codeChecksum" | "state" | "role"
> & {
  state: string;
  arn: string;
  region: string;
  codeChecksum: string;
  cnameTarget: string;
  /** The RAM policy, and possibly the role, that bindings created. */
  ramBinding?: FunctionPermissions;
};
/**
 * A function of Function Compute 3.0. It is also a host for runtime bindings, whose
 * permissions go into one policy on the role it runs as.
 */
export type Function = Resource<"Aliyun.FC.Function", FunctionProps, Attributes, FunctionBinding>;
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
const getRow = Effect.fn(function* (c: Client, name: string) {
  const row = yield* optional(c.fc("GetFunction", "GET", path + "/" + name, undefined, schema));
  if (!row) return;
  const { functionArn, state, role, ...rest } = row;
  return {
    role: role ?? "",
    attributes: {
      ...rest,
      state: state?.trim() || "Active",
      region: c.region,
      cnameTarget: cnameTarget(yield* c.accountId, c.region),
      arn: functionArn ?? `acs:fc:${c.region}:${yield* c.accountId}:functions/${name}`,
      codeChecksum: row.codeChecksum ?? "",
    } satisfies Attributes,
  };
});
const get = (c: Client, name: string) => getRow(c, name).pipe(Effect.map((r) => r?.attributes));
/** Whether Function Compute is still applying a create or an update. */
const isUpdating = (fn: { state?: string | null; lastUpdateStatus?: string | null }) =>
  fn.state === "Pending" || fn.lastUpdateStatus === "InProgress";
const isFailed = (fn: { state?: string | null; lastUpdateStatus?: string | null }) =>
  fn.state === "Failed" || fn.lastUpdateStatus === "Failed";
/** The role a function has now, and whether it is done with every change. */
const liveRole = (c: Client, name: string) =>
  optional(
    c.fc(
      "GetFunction",
      "GET",
      path + "/" + name,
      undefined,
      z.object({
        role: z.string().nullish(),
        state: z.string().nullish(),
        lastUpdateStatus: z.string().nullish(),
      }),
    ),
  );
/**
 * Whether Function Compute says that the function runs with `role` and is done
 * with every change. A function that is gone, a value that is missing and a state
 * nobody knows all mean no.
 */
const settledOn = (c: Client, name: string, role: string) =>
  liveRole(c, name).pipe(
    Effect.map(
      (row) =>
        row?.role?.toLowerCase() === role.toLowerCase() &&
        ["Active", "Inactive", "Failed"].includes(row.state ?? "") &&
        ["Successful", "Failed"].includes(row.lastUpdateStatus ?? ""),
    ),
  );
/** The role that takes the permissions of bindings, when the props name one. */
const declaredRole = (p: Pick<FunctionProps, "role" | "ramRole">) =>
  checked(() => {
    if (p.ramRole || !p.role) return p.ramRole;
    const { service, resource } = parseAcsArn(p.role);
    if (service !== "ram" || !resource.startsWith("role/"))
      throw invalid("Bindings need the role of a function to be the ARN of a RAM role");
    return { roleName: resource.slice("role/".length), arn: p.role };
  });
export const functionProvider = provider(Function, (client) => ({
  stables: ["functionName", "functionId", "arn", "region", "cnameTarget"],
  diff: ({ olds, news, output, ...bindings }) =>
    Effect.gen(function* () {
      const identity = yield* replacement<FunctionProps>({ client, olds, news, output }, [
        "functionName",
      ]);
      if (identity || !isResolved<FunctionProps>(news)) return withBindings(identity, bindings);
      const comparable = (p: FunctionProps) => ({
        ...p,
        region: undefined,
        code: codeDigest(p.code),
        // A role resource resolves to all of its attributes.
        ramRole: p.ramRole && [p.ramRole.roleName, p.ramRole.arn],
      });
      const same = deepEqual(comparable(olds), comparable(news));
      return withBindings({ action: same ? "noop" : "update" }, bindings);
    }),
  read: ({ output, olds }) =>
    Effect.gen(function* () {
      const name = output?.functionName ?? olds.functionName;
      if (!name) return;
      const live = yield* get(yield* client(output?.region ?? olds.region), name);
      if (!live || !output) return live && Unowned(live);
      return output.ramBinding ? { ...live, ramBinding: output.ramBinding } : live;
    }),
  reconcile: ({ id, instanceId, news, olds, output, bindings }) =>
    Effect.gen(function* () {
      const {
        region,
        functionName,
        environmentVariables = {},
        code,
        tags = {},
        ramRole: _,
        ...fields
      } = news;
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
      if (news.role && news.ramRole)
        return yield* invalid("Set either role or ramRole on a function");
      const statements = bindings.flatMap((b) => b.data.policyStatements ?? []);
      const { logConfig } = news;
      // Empty names are how Function Compute writes that there is no log.
      if (logConfig?.logstore && (statements.length || !(news.role || news.ramRole)))
        statements.push({
          Effect: "Allow",
          Action: ["log:PostLogStoreLogs"],
          Resource: [
            slsArn(
              c.region,
              yield* c.accountId,
              `project/${logConfig.project}/logstore/${logConfig.logstore}`,
            ),
          ],
        });
      const previous = output?.ramBinding;
      let ramBinding: Attributes["ramBinding"];
      if (statements.length) {
        const names = yield* permissionNames(id, instanceId);
        const declared = yield* declaredRole(news);
        const roleName = declared?.roleName ?? names.managedRole;
        ramBinding = {
          roleName,
          roleArn: declared?.arn ?? ramArn(yield* c.accountId, "role/" + roleName),
          policyName: yield* policyNameFor(names, roleName, statements),
          managedRole: !declared,
        };
      }
      // A create that failed halfway leaves a function that state does not know yet.
      const live = output ?? (functionName ? undefined : yield* get(c, name));
      const oldRole = live && (previous?.roleArn ?? olds?.ramRole?.arn ?? olds?.role);
      const role = ramBinding?.roleArn ?? news.ramRole?.arn ?? news.role;
      const labels = Object.entries(tags).map(([Key, Value]) => ({
        Key,
        Value,
      }));
      const payload = {
        ...fields,
        // An empty role takes the old one away. FC keeps a role left out of an update.
        role: role ?? (oldRole ? "" : undefined),
        environmentVariables: {
          ...Object.assign({}, ...bindings.map((b) => envStrings(b.data.env))),
          ...Object.fromEntries(
            Object.entries(environmentVariables).map(([k, v]) => [
              k,
              Redacted.isRedacted(v) ? Redacted.value(v) : v,
            ]),
          ),
        },
        code:
          code && "zipFile" in code
            ? { zipFile: zip(code.zipFile).toString("base64") }
            : code && {
                ossBucketName: code.ossBucketName,
                ossObjectName: code.ossObjectName,
                checksum: code.crc64Checksum,
              },
      };
      const write = whilePropagating(
        c,
        live
          ? c.fc("UpdateFunction", "PUT", path + "/" + name, payload, z.unknown())
          : c.fc(
              "CreateFunction",
              "POST",
              path,
              { ...payload, functionName: name, tags: labels },
              z.unknown(),
            ),
        rolePending(role !== undefined && role !== oldRole),
      );
      const settle = Effect.gen(function* () {
        const remove = live
          ? Object.keys(olds?.tags ?? {}).filter((k) => !Object.hasOwn(tags, k))
          : [];
        if (live && remove.length)
          yield* c.fc("UntagResources", "DELETE", "/tags-v2", undefined, z.unknown(), {
            ResourceType: "function",
            ResourceId: JSON.stringify([live.arn]),
            TagKey: JSON.stringify(remove),
          });
        if (live && labels.length)
          yield* c.fc(
            "TagResources",
            "POST",
            "/tags-v2",
            {
              ResourceType: "FUNCTION",
              ResourceId: [live.arn],
              Tag: labels,
            },
            z.unknown(),
          );
        const expectedRole = (role ?? "").toLowerCase();
        const roleChanged = Boolean(oldRole) && expectedRole !== oldRole!.toLowerCase();
        const settled = yield* poll(
          "FC function deployment",
          getRow(c, name),
          (r) =>
            !!r &&
            (isFailed(r.attributes) ||
              (!isUpdating(r.attributes) &&
                (!roleChanged || r.role.toLowerCase() === expectedRole))),
        );
        const result = settled?.attributes;
        if (!result || isFailed(result)) return yield* invalid("FC function deployment failed");
        return result;
      });
      const result = yield* ramBinding
        ? withPermissions(c, {
            next: ramBinding,
            statements,
            write,
            settle,
            keptOldRole:
              oldRole && oldRole.toLowerCase() !== ramBinding.roleArn.toLowerCase()
                ? settledOn(c, name, oldRole)
                : Effect.succeed(false),
          })
        : Effect.andThen(write, settle);
      // The function no longer uses the old role or policy.
      if (previous || ramBinding)
        yield* removePermissions(c, yield* permissionNames(id, instanceId), {
          old: previous,
          keep: ramBinding,
        });
      return ramBinding ? { ...result, ramBinding } : result;
    }),
  delete: ({ id, instanceId, olds, output }) =>
    Effect.gen(function* () {
      const c = yield* client(output.region);
      const live = yield* liveRole(c, output.functionName);
      yield* optional(
        c.fc("DeleteFunction", "DELETE", path + "/" + output.functionName, undefined, z.unknown()),
      );
      // A deployment without a clear end may have left permissions that state does not
      // know: on the role Alchemy names, the one in the props, or the one in use.
      const names = yield* permissionNames(id, instanceId);
      const roles = yield* Effect.forEach([olds, { role: live?.role ?? undefined }], (p) =>
        Effect.option(declaredRole(p)),
      );
      yield* removeAllPermissions(c, names, {
        old: output.ramBinding,
        roles: [
          names.managedRole,
          ...roles.flatMap((role) => Option.getOrUndefined(role)?.roleName ?? []),
        ],
      });
    }),
}));
