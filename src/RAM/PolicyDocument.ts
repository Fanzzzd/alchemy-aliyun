import { z } from "zod";
import {
  actionSchema,
  checkDocument,
  conditionSchema,
  documentOf,
  effectSchema,
  list,
  resourceSchema,
  stringSet,
} from "./documentSchema.js";

export type RamPolicyEffect = "Allow" | "Deny";
/** `{ [operator]: { [context key]: value } }`, e.g. `{ StringEquals: { "acs:SourceVpc": "vpc-1" } }`. */
export type RamPolicyCondition = Record<
  string,
  Record<string, string | number | boolean | readonly (string | number | boolean)[]>
>;
/** One statement of a RAM permission policy. */
export interface RamPolicyStatement {
  Effect: RamPolicyEffect;
  /** `<service>:<operation>`; `*` and `?` are wildcards. */
  Action: string | readonly string[];
  /** ACS resource names or `*`; `*` and `?` are wildcards. */
  Resource: string | readonly string[];
  Condition?: RamPolicyCondition;
}
/** A RAM permission policy. `"1"` is the only version RAM accepts. */
export interface RamPolicyDocument {
  Version: "1";
  Statement: readonly RamPolicyStatement[];
}
/** Who a trust policy lets assume a role. */
export interface RamPrincipal {
  /** Alibaba Cloud services, e.g. `fc.aliyuncs.com`. */
  Service?: string | readonly string[];
  /** RAM identities, e.g. `acs:ram::<account>:root` or `acs:ram::<account>:user/<name>`. */
  RAM?: string | readonly string[];
  /** Identity providers, e.g. `acs:ram::<account>:oidc-provider/<name>`. */
  Federated?: string | readonly string[];
}
/** One statement of a role's trust policy. */
export interface RamTrustStatement {
  Effect: RamPolicyEffect;
  Action: string | readonly string[];
  Principal: RamPrincipal;
  Condition?: RamPolicyCondition;
}
/** The trust policy of a RAM role. */
export interface RamTrustDocument {
  Version: "1";
  Statement: readonly RamTrustStatement[];
}

/** RAM rejects a policy document longer than this many bytes. */
export const MAX_POLICY_DOCUMENT_BYTES = 6144;

const permission = documentOf(
  z.strictObject({
    Effect: effectSchema,
    Action: actionSchema,
    Resource: resourceSchema,
    Condition: conditionSchema.optional(),
  }),
);
const trust = documentOf(
  z.strictObject({
    Effect: effectSchema,
    Action: actionSchema,
    Principal: z
      .strictObject({
        Service: stringSet.optional(),
        RAM: stringSet.optional(),
        Federated: stringSet.optional(),
      })
      .refine((p) => Object.values(p).some((v) => v !== undefined), "must name a principal"),
    Condition: conditionSchema.optional(),
  }),
);
/**
 * Check a permission policy: version `"1"`, at least one statement, a known
 * `Effect`, a non-empty `Action` and `Resource`, and every resource either `*`
 * or an ACS resource name. Unknown fields are rejected, so a misspelled
 * `Condition` cannot widen a grant. Throws `AliyunValidationError`.
 */
export const validatePolicyDocument = (document: unknown): RamPolicyDocument =>
  checkDocument(permission, document, "RAM policy document");
/** Check a role's trust policy the way {@link validatePolicyDocument} checks a permission policy. */
export const validateTrustDocument = (document: unknown): RamTrustDocument =>
  checkDocument(trust, document, "RAM trust policy document");

const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const sortedSet = (value: unknown): unknown => {
  const items = list(value);
  return items.every((item) => ["string", "number", "boolean"].includes(typeof item))
    ? [...new Set(items.map(String))].toSorted(compare)
    : value;
};
const sortedRecord = (value: Record<string, unknown>, each: (value: unknown) => unknown) =>
  Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .toSorted(([a], [b]) => compare(a, b))
      .map(([k, v]) => [k, each(v)]),
  );
function normalizeStatement(statement: unknown): unknown {
  if (!isRecord(statement)) return statement;
  const fields = sortedRecord(statement, (v) => v);
  for (const [key, value] of Object.entries(fields)) {
    if (key === "Condition" && isRecord(value)) {
      const operators = sortedRecord(value, (keys) =>
        isRecord(keys) ? sortedRecord(keys, sortedSet) : keys,
      );
      if (Object.keys(operators).length) fields[key] = operators;
      else delete fields[key];
    } else if (key === "Principal" && isRecord(value)) fields[key] = sortedRecord(value, sortedSet);
    else if (key !== "Effect") fields[key] = sortedSet(value);
  }
  return fields;
}
/**
 * The canonical form of a policy: single values become arrays, arrays are
 * sorted sets, statements are deduplicated and sorted, and keys are ordered.
 * It accepts any JSON a cloud API returns, so it never rejects a field.
 */
export function normalizePolicyDocument<T extends object>(document: T): T {
  const { Version, Statement, ...rest } = document as Record<string, unknown>;
  const statements = list(Statement ?? []).map((s) => JSON.stringify(normalizeStatement(s)));
  return {
    ...sortedRecord(rest, (v) => v),
    Statement: [...new Set(statements)].toSorted(compare).map((s): unknown => JSON.parse(s)),
    Version,
  } as T;
}
/** The canonical JSON of a policy. Two policies that only differ in order or array form are equal. */
export const canonicalizePolicyDocument = (document: object): string =>
  JSON.stringify(normalizePolicyDocument(document));

/**
 * One policy for the statements bindings ask for. It joins statements only
 * where the join grants exactly the same access: same effect, condition and
 * resources (actions are united), then same actions (resources are united).
 */
export function policyFromStatements(statements: readonly RamPolicyStatement[]): RamPolicyDocument {
  const unite = (input: readonly RamPolicyStatement[], field: "Action" | "Resource") => {
    const groups = new Map<string, RamPolicyStatement>();
    for (const statement of input) {
      const rest = JSON.stringify(normalizeStatement({ ...statement, [field]: [] }));
      groups.set(rest, {
        ...statement,
        [field]: [...list(groups.get(rest)?.[field] ?? []), ...list(statement[field])],
      });
    }
    return [...groups.values()];
  };
  const joined = unite(unite(statements, "Action"), "Resource");
  return normalizePolicyDocument(validatePolicyDocument({ Version: "1", Statement: joined }));
}

/** Match `*` (any run of characters) and `?` (one character) without backtracking blow-up. */
export function matchWildcard(pattern: string, value: string): boolean {
  let p = 0,
    v = 0,
    star = -1,
    resume = 0;
  while (v < value.length) {
    if (pattern[p] === "*") {
      star = p++;
      resume = v;
    } else if (p < pattern.length && (pattern[p] === "?" || pattern[p] === value[v])) {
      p++;
      v++;
    } else if (star >= 0) {
      p = star + 1;
      v = ++resume;
    } else return false;
  }
  while (pattern[p] === "*") p++;
  return p === pattern.length;
}
// A wildcard never crosses a field of the resource name: `acs:oss:*:bucket`
// is malformed rather than a match for every region and account.
function matchResource(pattern: string, value: string) {
  if (pattern === "*") return true;
  const fields = (arn: string) => {
    const parts = arn.split(":");
    return [...parts.slice(0, 4), parts.slice(4).join(":")];
  };
  const [p, v] = [fields(pattern), fields(value)];
  return value !== "*" && p.length === v.length && p.every((part, i) => matchWildcard(part, v[i]));
}

/** A request to test against policies. */
export interface RamRequest {
  /** e.g. `oss:GetObject`. */
  action: string;
  /** The full ACS resource name, or `*` for an operation without a resource. */
  resource: string;
  /** Condition context, e.g. `{ "acs:SourceVpc": "vpc-1" }`. */
  context?: Record<string, string | number | boolean>;
}
export interface RamDecision {
  allowed: boolean;
  decision: "Allow" | "ExplicitDeny" | "ImplicitDeny";
}
type Test = (actual: string, expected: string) => boolean;
const operators: Record<string, Test> = {
  StringEquals: (a, b) => a === b,
  StringNotEquals: (a, b) => a !== b,
  StringEqualsIgnoreCase: (a, b) => a.toLowerCase() === b.toLowerCase(),
  StringNotEqualsIgnoreCase: (a, b) => a.toLowerCase() !== b.toLowerCase(),
  StringLike: (a, b) => matchWildcard(b, a),
  StringNotLike: (a, b) => !matchWildcard(b, a),
  Bool: (a, b) => a.toLowerCase() === b.toLowerCase(),
};
/** Whether a condition holds, or `undefined` when the request cannot tell. */
function holds(condition: RamPolicyCondition | undefined, context: RamRequest["context"] = {}) {
  let unknown = false;
  for (const [operator, keys] of Object.entries(condition ?? {}))
    for (const [key, expected] of Object.entries(keys)) {
      const test = Object.hasOwn(operators, operator) ? operators[operator] : undefined;
      if (!test || !Object.hasOwn(context, key)) {
        unknown = true;
        continue;
      }
      const results = list(expected).map((e) => test(String(context[key]), String(e)));
      // Several values are alternatives, except under a negated operator.
      if (!(operator.includes("Not") ? results.every(Boolean) : results.some(Boolean)))
        return false;
    }
  return unknown ? undefined : true;
}
/**
 * Decide a request the way RAM does: an explicit `Deny` wins over any `Allow`,
 * and a request nothing allows is denied. Actions match case-insensitively,
 * resources case-sensitively. A condition the request cannot settle (an unknown
 * operator or a missing context key) fails closed: `Allow` does not apply and
 * `Deny` does. Throws `AliyunValidationError` for a malformed policy.
 */
export function evaluateRamPolicy(
  documents: readonly RamPolicyDocument[],
  request: RamRequest,
): RamDecision {
  let allowed = false;
  for (const document of documents)
    for (const statement of validatePolicyDocument(document).Statement) {
      if (
        !list(statement.Action).some((a) =>
          matchWildcard(a.toLowerCase(), request.action.toLowerCase()),
        ) ||
        !list(statement.Resource).some((r) => matchResource(r, request.resource))
      )
        continue;
      const applies = holds(statement.Condition, request.context);
      if (statement.Effect === "Deny") {
        if (applies !== false) return { allowed: false, decision: "ExplicitDeny" };
      } else if (applies) allowed = true;
    }
  return allowed ? { allowed, decision: "Allow" } : { allowed, decision: "ImplicitDeny" };
}
