import { Unowned } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { checked } from "../Errors.js";
import { physical, provider, replacement } from "../Lifecycle.js";
import { getPolicy, putPolicy, removePolicy } from "./api.js";
import {
  canonicalizePolicyDocument,
  validatePolicyDocument,
  type RamPolicyDocument,
} from "./PolicyDocument.js";

export interface PolicyProps {
  /** 1 to 128 letters, digits or `-`. Changing it replaces the policy. @default generated */
  policyName?: string;
  description?: string;
  document: RamPolicyDocument;
}
export interface PolicyAttributes {
  policyName: string;
  policyType: "Custom";
  description: string;
  /** The version in force, e.g. `v3`. */
  defaultVersion: string;
  /** The policy in canonical form. */
  document: RamPolicyDocument;
}
/**
 * A custom RAM policy. A changed document becomes a new default version. RAM
 * keeps five versions, so the oldest non-default one is deleted at the limit.
 *
 * ```ts
 * const policy = yield* Aliyun.RAM.Policy("ReadUploads", {
 *   document: {
 *     Version: "1",
 *     Statement: [
 *       { Effect: "Allow", Action: "oss:GetObject", Resource: Aliyun.Arn.ossArn("uploads", "*") },
 *     ],
 *   },
 * });
 * ```
 */
export type Policy = Resource<"Aliyun.RAM.Policy", PolicyProps, PolicyAttributes>;
export const Policy = Resource<Policy>("Aliyun.RAM.Policy");

const comparable = (p: PolicyProps) => ({
  description: p.description ?? "",
  document: canonicalizePolicyDocument(p.document),
});
export const policyProvider = provider(Policy, (client) => ({
  stables: ["policyName", "policyType"],
  diff: ({ olds, news, output }) =>
    Effect.gen(function* () {
      const diff = yield* replacement<PolicyProps>({ client, olds, news, output }, ["policyName"]);
      if (diff || !output || !isResolved<PolicyProps>(news)) return diff;
      return { action: deepEqual(comparable(olds), comparable(news)) ? "noop" : "update" } as const;
    }),
  read: ({ output, olds }) =>
    Effect.gen(function* () {
      const name = output?.policyName ?? olds?.policyName;
      if (!name) return;
      const live = yield* getPolicy(yield* client(), name);
      return live && !output ? Unowned(live) : live;
    }),
  reconcile: ({ id, instanceId, news, output }) =>
    Effect.gen(function* () {
      const document = yield* checked(() => validatePolicyDocument(news.document));
      return yield* putPolicy(yield* client(), {
        policyName: output?.policyName ?? (yield* physical(id, instanceId, news.policyName)),
        document,
        description: news.description ?? (output ? "" : undefined),
      });
    }),
  delete: ({ output }) => client().pipe(Effect.flatMap((c) => removePolicy(c, output.policyName))),
}));
