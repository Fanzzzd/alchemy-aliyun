import { type Cause, Effect, Exit } from "effect";
import { AliyunApiError, checked, isRejection, type AliyunError } from "../Errors.js";
import { physical } from "../Lifecycle.js";
import type { Client } from "../Protocol/client.js";
import { sha256 } from "../Protocol/common.js";
import {
  getRole,
  grantBound,
  listBound,
  listCustomPolicies,
  policyText,
  putRole,
  readBound,
  removeFromRoles,
  removeRole,
  restoreBound,
  revokeBound,
  trustServices,
  type BoundPolicy,
} from "../RAM/api.js";
import {
  canonicalizePolicyDocument,
  policyFromStatements,
  type RamPolicyStatement,
} from "../RAM/PolicyDocument.js";

/** The RAM policy, and possibly the role, that bindings created for a function. */
export interface FunctionPermissions extends BoundPolicy {
  roleArn: string;
  /** Whether Alchemy created the role and deletes it with the function. */
  managedRole: boolean;
}

/** What Alchemy calls the things in RAM that belong to one function. */
export interface PermissionNames {
  /** The name of every policy of the function is this one, or adds a dash and more to it. */
  policy: string;
  /** The role of a function that names none. */
  managedRole: string;
}
export const permissionNames = Effect.fn(function* (id: string, instanceId: string) {
  return {
    policy: yield* physical(id + "-bindings", instanceId),
    managedRole: yield* physical(id + "-role", instanceId),
  };
});
const belongsTo = (names: PermissionNames) => (policyName: string) =>
  policyName === names.policy || policyName.startsWith(names.policy + "-");
/**
 * The policy for these statements on this role. Another role or other statements
 * make another name, so a deployment never writes over a policy in use.
 */
export const policyNameFor = (
  names: PermissionNames,
  roleName: string,
  statements: readonly RamPolicyStatement[],
) =>
  checked(() => {
    const text = canonicalizePolicyDocument(policyFromStatements(statements));
    return [names.policy, ...[roleName, text].map((s) => sha256(s).slice(0, 8))].join("-");
  });

/**
 * Whether Function Compute cannot use the role yet. A new role takes a moment to
 * reach it. A caller without permission does not get it by waiting, so that
 * fails at once. An `AccessDenied` that says neither counts as a delay only for
 * a role this deployment created or gave its permissions.
 */
export const rolePending = (staged: boolean) => (e: unknown) =>
  e instanceof AliyunApiError &&
  (e.reason === "RoleNotAssumable" ||
    (staged && e.code === "AccessDenied" && e.reason === undefined));
/** Who takes on a role that Alchemy creates, and what the role says about itself. */
export interface ManagedRole {
  service: string;
  description: string;
}
const FUNCTION_ROLE: ManagedRole = {
  service: "fc.aliyuncs.com",
  description: "Created by Alchemy for one Function Compute function",
};
/** Take back what a failed deployment did. The failure itself is what the caller has to see. */
const compensate = <A, E, R>(what: string, undo: Effect.Effect<A, E, R>) =>
  undo.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(`Could not undo ${what} after a failure`, cause),
    ),
    Effect.asVoid,
  );
const whenFailed =
  <E, R>(undo: (cause: Cause.Cause<E>) => Effect.Effect<void, never, R>) =>
  <A, R2>(effect: Effect.Effect<A, E, R2>) =>
    Effect.onExit(effect, (exit) => (Exit.isFailure(exit) ? undo(exit.cause) : Effect.void));
const rejected = (cause: Cause.Cause<unknown>) =>
  cause.reasons.length > 0 &&
  cause.reasons.every((reason) => reason._tag === "Fail" && isRejection(reason.error));

/**
 * Look for something that a failed deployment may have left. Nothing says that it is
 * there, so a caller without permission to look gets a warning and goes on. That way
 * a function without bindings needs no access to RAM.
 */
const ifAllowed =
  (where: string) =>
  <A, R>(look: Effect.Effect<A, AliyunError, R>) =>
    look.pipe(
      Effect.catchIf(
        (e) => e instanceof AliyunApiError && e.status === 403,
        (e) =>
          Effect.logWarning(
            `Could not look ${where} for permissions that a failed deployment may have left: ${e.message}`,
          ).pipe(Effect.as(undefined)),
      ),
    );

/**
 * Delete what a function no longer needs: the policy in `old`, and every policy
 * that a deployment without a clear end left on the same role, on the role in
 * `keep`, or on one of `roles`. The policy and the role in `keep` stay. Any other
 * role goes when Alchemy created it for the function.
 */
export const removePermissions = Effect.fn(function* (
  c: Client,
  names: PermissionNames,
  options: { old?: FunctionPermissions; keep?: FunctionPermissions; roles?: readonly string[] },
) {
  const { old, keep, roles = [] } = options;
  for (const roleName of new Set([old?.roleName, keep?.roleName, ...roles])) {
    if (!roleName) continue;
    const isOld = roleName === old?.roleName;
    const known = isOld || roleName === keep?.roleName;
    const look = listBound(c, roleName);
    const found = yield* known ? look : look.pipe(ifAllowed("on RAM role " + roleName));
    const policies = new Set([
      ...(isOld ? [old.policyName] : []),
      ...(found ?? []).filter(belongsTo(names)),
    ]);
    if (keep) policies.delete(keep.policyName);
    for (const policyName of policies) yield* revokeBound(c, { roleName, policyName });
    const managed = (isOld && old.managedRole) || roleName === names.managedRole;
    if (found && managed && roleName !== keep?.roleName) yield* removeRole(c, roleName);
  }
});
/**
 * Delete everything in RAM that belongs to a function that is gone. After what is
 * on the roles it may have had, the policies of the account show the rest: one that
 * an earlier attempt detached and could not delete, or one on a role that neither
 * state nor the props name any more.
 */
export const removeAllPermissions = Effect.fn(function* (
  c: Client,
  names: PermissionNames,
  options: { old?: FunctionPermissions; roles: readonly string[] },
) {
  yield* removePermissions(c, names, options);
  const look = listCustomPolicies(c);
  const found = yield* options.old ? look : look.pipe(ifAllowed("in the RAM policies"));
  for (const policyName of (found ?? []).filter(belongsTo(names)))
    yield* removeFromRoles(c, policyName);
});

/**
 * Bring a function to the permissions in `next` without a moment in which
 * either version of it lacks one.
 *
 * The new statements get a policy of their own, next to whatever is on the role.
 * No policy that is there already changes, so the function that runs now keeps
 * its permissions, on this role or on another. The caller removes the old ones
 * after this succeeds.
 *
 * When something fails, the staged policy is taken back, and the role if it is
 * new, once it is sure that the function does not run with them:
 *
 * - a request that was refused at every attempt, or never sent, changed nothing;
 * - after any other failure Function Compute has to say that the function still
 *   has its earlier role, and that no change is under way.
 *
 * In every other case they stay, together with the old ones, until the next
 * deployment. A function that keeps its role is always such a case, because it
 * looks the same before and after the update.
 */
export const withPermissions = Effect.fn(function* <A, R>(
  c: Client,
  options: {
    next: FunctionPermissions;
    statements: readonly RamPolicyStatement[];
    /** The request that makes the function run with the role. */
    write: Effect.Effect<unknown, AliyunError, R>;
    /** Wait for the function to be ready. */
    settle: Effect.Effect<A, AliyunError, R>;
    /** Whether it is sure that the function still runs with the role it had, and that is another one. */
    keptOldRole: Effect.Effect<boolean, AliyunError, R>;
    /** Without it a function takes on the role itself. */
    role?: ManagedRole;
  },
) {
  const { next, statements, write, settle, keptOldRole } = options;
  const { service, description } = options.role ?? FUNCTION_ROLE;
  // Whatever RAM would not take has to fail before anything changes.
  yield* policyText(next.policyName, yield* checked(() => policyFromStatements(statements)));
  const before = yield* readBound(c, next);
  const newRole = next.managedRole && !(yield* getRole(c, next.roleName));

  const takeBack = Effect.gen(function* () {
    yield* restoreBound(c, next, before);
    if (newRole) yield* removeRole(c, next.roleName);
  });
  const undo = (unchanged: Effect.Effect<boolean, AliyunError, R>) =>
    compensate(
      `the permissions staged on RAM role ${next.roleName}`,
      Effect.flatMap(unchanged, (sure) =>
        sure
          ? takeBack
          : Effect.logWarning(
              `Kept the permissions staged on RAM role ${next.roleName}, because the function may run with them. The next deployment settles it`,
            ),
      ),
    );
  yield* Effect.gen(function* () {
    if (next.managedRole)
      yield* putRole(c, {
        roleName: next.roleName,
        trust: trustServices(service),
        description,
      });
    yield* grantBound(c, next, statements);
  }).pipe(whenFailed(() => undo(Effect.succeed(true))));
  yield* write.pipe(
    whenFailed((cause) => undo(rejected(cause) ? Effect.succeed(true) : keptOldRole)),
  );
  return yield* settle.pipe(whenFailed(() => undo(keptOldRole)));
});
