import { Unowned } from "alchemy/AdoptPolicy";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { provider, replacement } from "../Lifecycle.js";
import { attachPolicy, detachPolicy, isAttached, type PolicyType } from "./api.js";

export interface RolePolicyAttachmentProps {
  roleName: string;
  policyName: string;
  /** `System` for a policy Alibaba Cloud manages. @default "Custom" */
  policyType?: PolicyType;
}
export interface RolePolicyAttachmentAttributes {
  roleName: string;
  policyName: string;
  policyType: PolicyType;
}
/**
 * Attaches a policy to a {@link Role}. Every prop is identity, so a change
 * replaces the attachment.
 *
 * ```ts
 * yield* Aliyun.RAM.RolePolicyAttachment("Logs", {
 *   roleName: role.roleName,
 *   policyName: "AliyunLogFullAccess",
 *   policyType: "System",
 * });
 * ```
 */
export type RolePolicyAttachment = Resource<
  "Aliyun.RAM.RolePolicyAttachment",
  RolePolicyAttachmentProps,
  RolePolicyAttachmentAttributes
>;
export const RolePolicyAttachment = Resource<RolePolicyAttachment>(
  "Aliyun.RAM.RolePolicyAttachment",
);

const resolve = (p: RolePolicyAttachmentProps): RolePolicyAttachmentAttributes => ({
  roleName: p.roleName,
  policyName: p.policyName,
  policyType: p.policyType ?? "Custom",
});
const grantee = (p: RolePolicyAttachmentAttributes) => ({
  kind: "Role" as const,
  name: p.roleName,
});
export const rolePolicyAttachmentProvider = provider(RolePolicyAttachment, (client) => ({
  stables: ["roleName", "policyName", "policyType"],
  diff: ({ olds, news, output }) =>
    replacement<RolePolicyAttachmentProps>(
      { client, olds, news, output, identityDefaults: { policyType: "Custom" } },
      ["roleName", "policyName", "policyType"],
    ),
  read: ({ olds, output }) =>
    Effect.gen(function* () {
      if (!output && !(olds?.roleName && olds.policyName)) return;
      const target = output ?? resolve(olds);
      if (!(yield* isAttached(yield* client(), grantee(target), target))) return;
      return output ? target : Unowned(target);
    }),
  reconcile: ({ news }) =>
    Effect.gen(function* () {
      const target = resolve(news);
      yield* attachPolicy(yield* client(), grantee(target), target);
      return target;
    }),
  delete: ({ output }) =>
    client().pipe(Effect.flatMap((c) => detachPolicy(c, grantee(output), output))),
}));
