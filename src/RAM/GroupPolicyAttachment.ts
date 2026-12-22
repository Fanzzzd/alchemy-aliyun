import { Unowned } from "alchemy/AdoptPolicy";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { provider, replacement } from "../Lifecycle.js";
import { attachPolicy, detachPolicy, isAttached, type PolicyType } from "./api.js";

export interface GroupPolicyAttachmentProps {
  groupName: string;
  policyName: string;
  /** `System` for a policy Alibaba Cloud manages. @default "Custom" */
  policyType?: PolicyType;
}
export interface GroupPolicyAttachmentAttributes {
  groupName: string;
  policyName: string;
  policyType: PolicyType;
}
/**
 * Attaches a policy to a {@link Group}. Every prop is identity, so a change
 * replaces the attachment.
 */
export type GroupPolicyAttachment = Resource<
  "Aliyun.RAM.GroupPolicyAttachment",
  GroupPolicyAttachmentProps,
  GroupPolicyAttachmentAttributes
>;
export const GroupPolicyAttachment = Resource<GroupPolicyAttachment>(
  "Aliyun.RAM.GroupPolicyAttachment",
);

const resolve = (p: GroupPolicyAttachmentProps): GroupPolicyAttachmentAttributes => ({
  groupName: p.groupName,
  policyName: p.policyName,
  policyType: p.policyType ?? "Custom",
});
const grantee = (p: GroupPolicyAttachmentAttributes) => ({
  kind: "Group" as const,
  name: p.groupName,
});
export const groupPolicyAttachmentProvider = provider(GroupPolicyAttachment, (client) => ({
  stables: ["groupName", "policyName", "policyType"],
  diff: ({ olds, news, output }) =>
    replacement<GroupPolicyAttachmentProps>(
      { client, olds, news, output, identityDefaults: { policyType: "Custom" } },
      ["groupName", "policyName", "policyType"],
    ),
  read: ({ olds, output }) =>
    Effect.gen(function* () {
      if (!output && !(olds?.groupName && olds.policyName)) return;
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
