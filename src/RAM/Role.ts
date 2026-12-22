import { Unowned } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { checked, invalid } from "../Errors.js";
import { physical, provider, replacement, withBindings } from "../Lifecycle.js";
import type { Client } from "../Protocol/client.js";
import { getRole, grantBound, putRole, removeRole, revokeBound, trustServices } from "./api.js";
import {
  canonicalizePolicyDocument,
  validateTrustDocument,
  type RamPolicyStatement,
  type RamTrustDocument,
} from "./PolicyDocument.js";

export type RoleProps = {
  /** 1 to 64 letters, digits, `.` or `-`. Changing it replaces the role. @default generated */
  roleName?: string;
  description?: string;
  /** Longest session `sts:AssumeRole` may ask for, 3600 to 43200 seconds. @default 3600 */
  maxSessionDuration?: number;
} & (
  | {
      /** Who may assume the role. */
      assumeRolePolicyDocument: RamTrustDocument;
      trustService?: undefined;
    }
  | {
      /** Alibaba Cloud services that may assume the role, e.g. `fc.aliyuncs.com`. */
      trustService: string | string[];
      assumeRolePolicyDocument?: undefined;
    }
);
export interface RoleAttributes {
  roleId: string;
  roleName: string;
  arn: string;
  description: string;
  maxSessionDuration: number;
  /** The trust policy in canonical form. */
  assumeRolePolicyDocument: RamTrustDocument;
  /** The custom policy holding what bindings granted, when anything is bound. */
  boundPolicyName?: string;
}
/** What a binding attaches to a role. */
export interface RoleBinding {
  policyStatements?: RamPolicyStatement[];
}
/**
 * A RAM role: an identity without keys that a service or a RAM user assumes.
 * RAM is global, so a role has no region.
 *
 * Statements that bindings put on the role live in one custom policy the role
 * manages. RAM has no inline policies.
 *
 * ```ts
 * const role = yield* Aliyun.RAM.Role("Worker", { trustService: "fc.aliyuncs.com" });
 * ```
 */
export type Role = Resource<"Aliyun.RAM.Role", RoleProps, RoleAttributes, RoleBinding>;
export const Role = Resource<Role>("Aliyun.RAM.Role");

const trustOf = (p: RoleProps) =>
  checked(() => {
    if ((p.assumeRolePolicyDocument === undefined) === (p.trustService === undefined))
      throw invalid("A RAM role needs either assumeRolePolicyDocument or trustService");
    return validateTrustDocument(p.assumeRolePolicyDocument ?? trustServices(p.trustService ?? []));
  });
const comparable = (p: RoleProps) =>
  trustOf(p).pipe(
    Effect.map((trust) => ({
      description: p.description ?? "",
      maxSessionDuration: p.maxSessionDuration ?? 3600,
      trust: canonicalizePolicyDocument(trust),
    })),
  );
const read = Effect.fn(function* (c: Client, roleName: string, boundPolicyName?: string) {
  const live = yield* getRole(c, roleName);
  return live && { ...live, ...(boundPolicyName ? { boundPolicyName } : {}) };
});
export const roleProvider = provider(Role, (client) => ({
  stables: ["roleId", "roleName", "arn"],
  diff: ({ olds, news, output, ...bindings }) =>
    Effect.gen(function* () {
      const diff = yield* replacement<RoleProps>({ client, olds, news, output }, ["roleName"]);
      if (diff || !output || !isResolved<RoleProps>(news)) return withBindings(diff, bindings);
      const same = deepEqual(yield* comparable(olds), yield* comparable(news));
      return withBindings({ action: same ? "noop" : "update" }, bindings);
    }),
  read: ({ output, olds }) =>
    Effect.gen(function* () {
      const name = output?.roleName ?? olds?.roleName;
      if (!name) return;
      const live = yield* read(yield* client(), name, output?.boundPolicyName);
      return live && !output ? Unowned(live) : live;
    }),
  reconcile: ({ id, instanceId, news, output, bindings }) =>
    Effect.gen(function* () {
      const c = yield* client();
      const roleName = output?.roleName ?? (yield* physical(id, instanceId, news.roleName));
      const role = yield* putRole(c, {
        roleName,
        trust: yield* trustOf(news),
        description: news.description,
        maxSessionDuration: news.maxSessionDuration,
      });
      const statements = bindings.flatMap((b) => b.data.policyStatements ?? []);
      const policyName = output?.boundPolicyName ?? (yield* physical(id + "-bindings", instanceId));
      if (statements.length) {
        yield* grantBound(c, { roleName, policyName }, statements);
        return { ...role, boundPolicyName: policyName };
      }
      if (output?.boundPolicyName) yield* revokeBound(c, { roleName, policyName });
      return role;
    }),
  delete: ({ output }) =>
    Effect.gen(function* () {
      const c = yield* client();
      if (output.boundPolicyName)
        yield* revokeBound(c, { roleName: output.roleName, policyName: output.boundPolicyName });
      yield* removeRole(c, output.roleName);
    }),
}));
