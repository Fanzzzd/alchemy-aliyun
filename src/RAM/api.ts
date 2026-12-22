import { Effect } from "effect";
import { z } from "zod";
import { AliyunApiError, AliyunConflictError, checked, invalid } from "../Errors.js";
import { optional } from "../Lifecycle.js";
import { isUnknownEntity, readBack, whilePropagating } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";
import type { Params } from "../Protocol/common.js";
import {
  canonicalizePolicyDocument,
  MAX_POLICY_DOCUMENT_BYTES,
  normalizePolicyDocument,
  policyFromStatements,
  type RamPolicyDocument,
  type RamPolicyStatement,
  type RamTrustDocument,
} from "./PolicyDocument.js";

/** `Custom` policies belong to the account, `System` policies to Alibaba Cloud. */
export type PolicyType = "Custom" | "System";
export interface PolicyRef {
  policyName: string;
  policyType: PolicyType;
}
/** Whom a policy is attached to. */
export type Grantee = { kind: "Role" | "User" | "Group"; name: string };

/** RAM keeps at most five versions of a custom policy. */
const MAX_POLICY_VERSIONS = 5;
const text = z.string().nullish();
const policySchema = z.object({
  Policy: z.object({ PolicyName: z.string(), Description: text, DefaultVersion: z.string() }),
  DefaultPolicyVersion: z.object({ PolicyDocument: z.string(), VersionId: z.string() }),
});
const versionsSchema = z.object({
  PolicyVersions: z.object({
    PolicyVersion: z
      .array(z.object({ VersionId: z.string(), IsDefaultVersion: z.boolean() }))
      .default([]),
  }),
});
const attachedSchema = z.object({
  Policies: z.object({
    Policy: z.array(z.object({ PolicyName: z.string(), PolicyType: z.string() })).default([]),
  }),
});
const policiesSchema = attachedSchema.extend({ IsTruncated: z.boolean(), Marker: text });
const entitiesSchema = z.object({
  Roles: z.object({ Role: z.array(z.object({ RoleName: z.string() })).default([]) }),
});
const roleSchema = z.object({
  Role: z.object({
    RoleId: z.string(),
    RoleName: z.string(),
    Arn: z.string(),
    Description: text,
    AssumeRolePolicyDocument: z.string(),
    MaxSessionDuration: z.coerce.number().nullish(),
  }),
});

/** Treat "already exists" as success, for writes that are the same every time. */
export const existing = <A, E, R>(write: Effect.Effect<A, E, R>) =>
  write.pipe(
    Effect.asVoid,
    Effect.catchIf(
      (e) => e instanceof AliyunConflictError && e.code.startsWith("EntityAlreadyExists"),
      () => Effect.void,
    ),
  );
const parseDocument = <T extends object>(document: string) =>
  checked(() => normalizePolicyDocument(JSON.parse(document) as T));
/** Names in RAM allow fewer characters than the API error explains. */
export const checkName = (label: string, name: string, pattern: RegExp) =>
  pattern.test(name) ? Effect.void : Effect.fail(invalid(`Invalid RAM ${label}: ${name}`));

export const getPolicy = Effect.fn(function* (c: Client, policyName: string) {
  const row = yield* optional(
    c.rpc("ram", "GetPolicy", { PolicyName: policyName, PolicyType: "Custom" }, policySchema),
  );
  if (!row) return;
  return {
    policyName: row.Policy.PolicyName,
    policyType: "Custom" as const,
    description: row.Policy.Description ?? "",
    defaultVersion: row.DefaultPolicyVersion.VersionId,
    document: yield* parseDocument<RamPolicyDocument>(row.DefaultPolicyVersion.PolicyDocument),
  };
});
const listVersions = (c: Client, policyName: string) =>
  c
    .rpc(
      "ram",
      "ListPolicyVersions",
      { PolicyName: policyName, PolicyType: "Custom" },
      versionsSchema,
    )
    .pipe(
      Effect.map((r) =>
        // Version ids count up: v1, v2, ... v10.
        r.PolicyVersions.PolicyVersion.toSorted(
          (a, b) => Number(a.VersionId.slice(1)) - Number(b.VersionId.slice(1)),
        ),
      ),
    );
const deleteVersion = (c: Client, PolicyName: string, VersionId: string) =>
  optional(c.rpc("ram", "DeletePolicyVersion", { PolicyName, VersionId }, z.unknown()));
/** The text RAM gets for a policy. It fails when RAM would not take the name or the size. */
export const policyText = Effect.fn(function* (policyName: string, document: RamPolicyDocument) {
  yield* checkName("policy name", policyName, /^[A-Za-z0-9-]{1,128}$/);
  const text = canonicalizePolicyDocument(document);
  const size = Buffer.byteLength(text);
  if (size > MAX_POLICY_DOCUMENT_BYTES)
    return yield* invalid(
      `RAM policy ${policyName} is ${size} bytes and RAM allows ${MAX_POLICY_DOCUMENT_BYTES}. Split its statements over several policies or hosts`,
    );
  return text;
});
/**
 * Make `document` the default version of a custom policy, creating the policy
 * when it does not exist. At the version limit the oldest non-default version
 * goes first. A live policy that already says the same is left alone.
 */
export const putPolicy = Effect.fn(function* (
  c: Client,
  policy: { policyName: string; document: RamPolicyDocument; description?: string },
) {
  const { policyName, description } = policy;
  const PolicyDocument = yield* policyText(policyName, policy.document);
  const live = yield* getPolicy(c, policyName);
  if (!live)
    yield* c.rpc(
      "ram",
      "CreatePolicy",
      { PolicyName: policyName, Description: description, PolicyDocument },
      z.unknown(),
    );
  else if (canonicalizePolicyDocument(live.document) !== PolicyDocument) {
    const versions = yield* listVersions(c, policyName);
    const excess = versions.length - MAX_POLICY_VERSIONS + 1;
    if (excess > 0)
      yield* Effect.forEach(
        versions.filter((v) => !v.IsDefaultVersion).slice(0, excess),
        (v) => deleteVersion(c, policyName, v.VersionId),
        { discard: true },
      );
    yield* c.rpc(
      "ram",
      "CreatePolicyVersion",
      { PolicyName: policyName, PolicyDocument, SetAsDefault: true },
      z.unknown(),
    );
  }
  if (live && description !== undefined && description !== live.description)
    yield* c.rpc(
      "ram",
      "UpdatePolicyDescription",
      { PolicyName: policyName, NewDescription: description },
      z.unknown(),
    );
  return yield* readBack(
    c,
    "RAM policy " + policyName,
    getPolicy(c, policyName),
    (policy) => canonicalizePolicyDocument(policy.document) === PolicyDocument,
  );
});
/** Delete a custom policy with its versions. It must be detached first. */
export const removePolicy = Effect.fn(function* (c: Client, policyName: string) {
  const versions = (yield* optional(listVersions(c, policyName))) ?? [];
  yield* Effect.forEach(
    versions.filter((v) => !v.IsDefaultVersion),
    (v) => deleteVersion(c, policyName, v.VersionId),
    { discard: true },
  );
  yield* detached(
    c,
    optional(c.rpc("ram", "DeletePolicy", { PolicyName: policyName }, z.unknown())),
  );
});
/** Delete something right after taking away what blocked it, which RAM may still see for a moment. */
export const detached = <A, E, R>(c: Client, remove: Effect.Effect<A, E, R>) =>
  whilePropagating(
    c,
    remove,
    (e) =>
      e instanceof AliyunConflictError &&
      /^DeleteConflict\.(Policy\.(Role|User|Group|Version)|Role\.Policy|User\.(Policy|Group|AccessKey)|Group\.(Policy|User))$/.test(
        e.code,
      ),
  );

const attachments = {
  Role: {
    attach: (c: Client, p: Params) => c.rpc("ram", "AttachPolicyToRole", p, z.unknown()),
    detach: (c: Client, p: Params) => c.rpc("ram", "DetachPolicyFromRole", p, z.unknown()),
    list: (c: Client, p: Params) => c.rpc("ram", "ListPoliciesForRole", p, attachedSchema),
  },
  User: {
    attach: (c: Client, p: Params) => c.rpc("ram", "AttachPolicyToUser", p, z.unknown()),
    detach: (c: Client, p: Params) => c.rpc("ram", "DetachPolicyFromUser", p, z.unknown()),
    list: (c: Client, p: Params) => c.rpc("ram", "ListPoliciesForUser", p, attachedSchema),
  },
  Group: {
    attach: (c: Client, p: Params) => c.rpc("ram", "AttachPolicyToGroup", p, z.unknown()),
    detach: (c: Client, p: Params) => c.rpc("ram", "DetachPolicyFromGroup", p, z.unknown()),
    list: (c: Client, p: Params) => c.rpc("ram", "ListPoliciesForGroup", p, attachedSchema),
  },
};
const attachment = (to: Grantee, p: PolicyRef) => ({
  PolicyName: p.policyName,
  PolicyType: p.policyType,
  [to.kind + "Name"]: to.name,
});
/** Attach a policy. Either side may be so new that RAM does not know it everywhere. */
export const attachPolicy = (c: Client, to: Grantee, policy: PolicyRef) =>
  whilePropagating(
    c,
    existing(attachments[to.kind].attach(c, attachment(to, policy))),
    isUnknownEntity,
  );
export const detachPolicy = (c: Client, from: Grantee, policy: PolicyRef) =>
  optional(attachments[from.kind].detach(c, attachment(from, policy))).pipe(Effect.asVoid);
/** Every policy attached to `to`, in one page, or undefined when there is no `to`. */
const attachedTo = (c: Client, to: Grantee) =>
  optional(attachments[to.kind].list(c, { [to.kind + "Name"]: to.name })).pipe(
    Effect.map((r) => r?.Policies.Policy),
  );
export const isAttached = (c: Client, to: Grantee, policy: PolicyRef) =>
  attachedTo(c, to).pipe(
    Effect.map((attached) =>
      Boolean(
        attached?.some(
          (p) => p.PolicyName === policy.policyName && p.PolicyType === policy.policyType,
        ),
      ),
    ),
  );

export const getRole = Effect.fn(function* (c: Client, roleName: string) {
  const row = yield* optional(c.rpc("ram", "GetRole", { RoleName: roleName }, roleSchema));
  if (!row) return;
  return {
    roleId: row.Role.RoleId,
    roleName: row.Role.RoleName,
    arn: row.Role.Arn,
    description: row.Role.Description ?? "",
    maxSessionDuration: row.Role.MaxSessionDuration ?? 3600,
    assumeRolePolicyDocument: yield* parseDocument<RamTrustDocument>(
      row.Role.AssumeRolePolicyDocument,
    ),
  };
});
/** Create a role, or bring an existing one to the wanted settings. */
export const putRole = Effect.fn(function* (
  c: Client,
  role: {
    roleName: string;
    trust: RamTrustDocument;
    description?: string;
    maxSessionDuration?: number;
  },
) {
  const { roleName, description, maxSessionDuration } = role;
  yield* checkName("role name", roleName, /^[A-Za-z0-9.-]{1,64}$/);
  const document = canonicalizePolicyDocument(role.trust);
  const live = yield* getRole(c, roleName);
  if (!live)
    yield* whilePropagating(
      c,
      c.rpc(
        "ram",
        "CreateRole",
        {
          RoleName: roleName,
          Description: description,
          AssumeRolePolicyDocument: document,
          MaxSessionDuration: maxSessionDuration,
        },
        z.unknown(),
      ),
      // RAM checks that the users and roles a trust policy names exist. The
      // document itself is valid, so a refusal can only mean one of them is new.
      (e) =>
        role.trust.Statement.some((s) => s.Principal.RAM !== undefined) &&
        (isUnknownEntity(e) ||
          (e instanceof AliyunApiError && e.code === "MalformedPolicyDocument")),
    );
  else if (
    canonicalizePolicyDocument(live.assumeRolePolicyDocument) !== document ||
    live.description !== (description ?? "") ||
    live.maxSessionDuration !== (maxSessionDuration ?? 3600)
  )
    yield* c.rpc(
      "ram",
      "UpdateRole",
      {
        RoleName: roleName,
        NewDescription: description ?? "",
        NewAssumeRolePolicyDocument: document,
        NewMaxSessionDuration: maxSessionDuration ?? 3600,
      },
      z.unknown(),
    );
  return yield* readBack(c, "RAM role " + roleName, getRole(c, roleName));
});
export const removeRole = (c: Client, roleName: string) =>
  detached(c, optional(c.rpc("ram", "DeleteRole", { RoleName: roleName }, z.unknown()))).pipe(
    Effect.asVoid,
  );

/** Trust policy that lets Alibaba Cloud services assume a role. */
export const trustServices = (service: string | readonly string[]): RamTrustDocument => ({
  Version: "1",
  Statement: [{ Effect: "Allow", Action: "sts:AssumeRole", Principal: { Service: service } }],
});

/** The custom policy that holds what bindings granted to one role. */
export interface BoundPolicy {
  roleName: string;
  policyName: string;
}
const boundTo = ({ roleName }: BoundPolicy): Grantee => ({ kind: "Role", name: roleName });
const boundPolicy = ({ policyName }: BoundPolicy): PolicyRef => ({
  policyName,
  policyType: "Custom",
});
/** The bound policy as it is now, or undefined when there is none. */
export const readBound = Effect.fn(function* (c: Client, bound: BoundPolicy) {
  const policy = yield* getPolicy(c, bound.policyName);
  if (!policy) return;
  return {
    statements: policy.document.Statement,
    attached: yield* isAttached(c, boundTo(bound), boundPolicy(bound)),
  };
});
const customNames = (policies: { PolicyName: string; PolicyType: string }[]) =>
  policies.filter((p) => p.PolicyType === "Custom").map((p) => p.PolicyName);
/** The names of the custom policies on a role, or undefined when there is no such role. */
export const listBound = (c: Client, roleName: string) =>
  attachedTo(c, { kind: "Role", name: roleName }).pipe(
    Effect.map((attached) => attached && customNames(attached)),
  );
/** The names of all custom policies of the account, attached or not. */
export const listCustomPolicies = Effect.fn(function* (c: Client) {
  const names: string[] = [];
  let marker: string | undefined;
  while (true) {
    const page = yield* c.rpc(
      "ram",
      "ListPolicies",
      { PolicyType: "Custom", MaxItems: 1000, Marker: marker },
      policiesSchema,
    );
    names.push(...customNames(page.Policies.Policy));
    if (!page.IsTruncated) return names;
    if (!page.Marker || page.Marker === marker)
      return yield* invalid("RAM lists more policies and does not say where to go on");
    marker = page.Marker;
  }
});
/** Detach a custom policy from every role that has it, and delete it. */
export const removeFromRoles = Effect.fn(function* (c: Client, policyName: string) {
  const policy: PolicyRef = { policyName, policyType: "Custom" };
  const entities = yield* optional(
    c.rpc(
      "ram",
      "ListEntitiesForPolicy",
      { PolicyName: policyName, PolicyType: "Custom" },
      entitiesSchema,
    ),
  );
  for (const { RoleName } of entities?.Roles.Role ?? [])
    yield* detachPolicy(c, { kind: "Role", name: RoleName }, policy);
  yield* removePolicy(c, policyName);
});
/** Put the statements in the bound policy and attach it. RAM has no inline policies. */
export const grantBound = Effect.fn(function* (
  c: Client,
  bound: BoundPolicy,
  statements: readonly RamPolicyStatement[],
) {
  yield* putPolicy(c, {
    policyName: bound.policyName,
    document: yield* checked(() => policyFromStatements(statements)),
  });
  yield* attachPolicy(c, boundTo(bound), boundPolicy(bound));
});
/** Detach the bound policy from its role and delete it. */
export const revokeBound = (c: Client, bound: BoundPolicy) =>
  detachPolicy(c, boundTo(bound), boundPolicy(bound)).pipe(
    Effect.andThen(removePolicy(c, bound.policyName)),
  );
/** Bring the bound policy back to what {@link readBound} saw. */
export const restoreBound = Effect.fn(function* (
  c: Client,
  bound: BoundPolicy,
  before: Effect.Success<ReturnType<typeof readBound>>,
) {
  if (!before) return yield* revokeBound(c, bound);
  if (!before.attached) yield* detachPolicy(c, boundTo(bound), boundPolicy(bound));
  yield* putPolicy(c, {
    policyName: bound.policyName,
    document: { Version: "1", Statement: before.statements },
  });
  if (before.attached) yield* attachPolicy(c, boundTo(bound), boundPolicy(bound));
});
