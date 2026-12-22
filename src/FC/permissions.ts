import { type Cause, Effect, Exit } from "effect";
import { checked, isRejection, type AliyunError } from "../Errors.js";
import type { Client } from "../Protocol/client.js";
import {
  grantBound,
  putRole,
  readBound,
  removeRole,
  restoreBound,
  revokeBound,
  trustServices,
  type BoundPolicy,
} from "../RAM/api.js";
import {
  MAX_POLICY_DOCUMENT_BYTES,
  policyFromStatements,
  type RamPolicyStatement,
} from "../RAM/PolicyDocument.js";

/** The RAM policy, and possibly the role, that bindings created for a function. */
export interface FunctionPermissions extends BoundPolicy {
  roleArn: string;
  /** Whether Alchemy created the role and deletes it with the function. */
  managedRole: boolean;
}

/** What tells which permissions a function needs. */
export interface LiveFunction {
  role?: string | null;
  /** Whether Function Compute is still applying a change. */
  updating: boolean;
}

const putManagedRole = (c: Client, roleName: string) =>
  putRole(c, {
    roleName,
    trust: trustServices("fc.aliyuncs.com"),
    description: "Created by Alchemy for one Function Compute function",
  });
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

/** Delete the policy of a function, and the role when Alchemy created it. */
export const removePermissions = Effect.fn(function* (
  c: Client,
  old: FunctionPermissions,
  keepRole?: string,
) {
  yield* revokeBound(c, old);
  if (old.managedRole && old.roleName !== keepRole) yield* removeRole(c, old.roleName);
});

/**
 * Bring a function to the permissions in `next` without a moment in which
 * either version of it lacks one, or a role has one it was not given.
 *
 * A function that keeps its role gets the new statements in addition to the old
 * ones, and loses the old ones after it moved on. A function that gets another
 * role finds a policy of its own there. The old role and its policy stay as
 * they are until the caller removes them.
 *
 * When something fails, the staged permissions are taken back unless the
 * function may run with them. How to tell depends on the role:
 *
 * - a function that did not have the role before runs with the new permissions
 *   when it has the role now, or when an update that nobody refused is under way;
 * - a function that had the role all along looks the same either way, so only
 *   the failure decides. A request that was refused at every attempt, or never
 *   sent, changed nothing, and the policy goes back to what it was, or away if it
 *   is new. Otherwise the role keeps both until the next deployment.
 */
export const withPermissions = Effect.fn(function* <A, R>(
  c: Client,
  options: {
    next: FunctionPermissions;
    previous: FunctionPermissions | undefined;
    statements: readonly RamPolicyStatement[];
    /** The request that makes the function run with the role. */
    write: Effect.Effect<unknown, AliyunError, R>;
    /** Wait for the function to be ready. */
    settle: Effect.Effect<A, AliyunError, R>;
    /** Whether `write` changes a function that is there already. */
    exists: boolean;
    /** The function as it is now, if there is one. */
    live: Effect.Effect<LiveFunction | undefined, AliyunError, R>;
  },
) {
  const { next, previous, statements, write, settle, exists, live } = options;
  const hasRole = (fn: LiveFunction | undefined) =>
    fn?.role?.toLowerCase() === next.roleArn.toLowerCase();
  const hadRole = previous?.policyName === next.policyName || (exists && hasRole(yield* live));
  const before = yield* readBound(c, next);

  const takeBack = (mayHaveArrived: boolean) =>
    compensate(
      `the permissions staged on RAM role ${next.roleName}`,
      Effect.gen(function* () {
        if (hadRole) {
          if (!mayHaveArrived) yield* restoreBound(c, next, before);
          return;
        }
        const now = yield* live;
        if (hasRole(now) || (mayHaveArrived && now?.updating)) return;
        yield* removePermissions(c, next, previous?.roleName);
      }),
    );
  const old = (hadRole && before?.statements) || [];
  const both = [...old, ...statements];
  // Two full policies may not fit into one. The new version then comes first.
  const union = yield* checked(() => policyFromStatements(both));
  const fits = Buffer.byteLength(JSON.stringify(union)) <= MAX_POLICY_DOCUMENT_BYTES;
  yield* Effect.gen(function* () {
    if (next.managedRole) yield* putManagedRole(c, next.roleName);
    yield* grantBound(c, next, fits ? both : statements);
  }).pipe(whenFailed(() => takeBack(false)));
  yield* write.pipe(whenFailed((cause) => takeBack(!rejected(cause))));
  const result = yield* settle.pipe(whenFailed(() => takeBack(true)));
  if (old.length) yield* grantBound(c, next, statements);
  return result;
});
