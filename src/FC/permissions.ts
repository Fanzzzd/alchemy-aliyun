import { type Cause, Effect, Exit } from "effect";
import { isRejection, type AliyunError } from "../Errors.js";
import type { Client } from "../Protocol/client.js";
import {
  boundStatements,
  grantBound,
  putRole,
  removeRole,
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
 * When `write` fails, everything staged for it is taken back, unless the
 * function runs with it after all.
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
    /** ARN of the role the live function has, if any. */
    liveRole: Effect.Effect<string | undefined, AliyunError, R>;
  },
) {
  const { next, previous, statements, write, settle, liveRole } = options;
  if (previous?.policyName === next.policyName) {
    if (next.managedRole) yield* putManagedRole(c, next.roleName);
    const before = yield* boundStatements(c, next.policyName);
    const both = [...before, ...statements];
    // Two full policies may not fit into one. The new version then comes first.
    const fits =
      Buffer.byteLength(JSON.stringify(policyFromStatements(both))) <= MAX_POLICY_DOCUMENT_BYTES;
    const restore = compensate(
      `the change to RAM policy ${next.policyName}`,
      before.length ? grantBound(c, next, before) : revokeBound(c, next),
    );
    yield* grantBound(c, next, fits ? both : statements).pipe(whenFailed(() => restore));
    // Without an answer the new version may be live, and it needs its permissions.
    yield* write.pipe(whenFailed((cause) => (rejected(cause) ? restore : Effect.void)));
    const result = yield* settle;
    yield* grantBound(c, next, statements);
    return result;
  }
  const stage = Effect.gen(function* () {
    if (next.managedRole) yield* putManagedRole(c, next.roleName);
    yield* grantBound(c, next, statements);
  });
  const discard = compensate(
    `the permissions staged on RAM role ${next.roleName}`,
    Effect.gen(function* () {
      const inUse = (yield* liveRole)?.toLowerCase() === next.roleArn.toLowerCase();
      if (!inUse) yield* removePermissions(c, next, previous?.roleName);
    }),
  );
  return yield* stage.pipe(
    Effect.andThen(write),
    Effect.andThen(settle),
    whenFailed(() => discard),
  );
});
