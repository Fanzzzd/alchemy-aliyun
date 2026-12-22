import { Unowned } from "alchemy/AdoptPolicy";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { provider, replacement } from "../Lifecycle.js";
import { attachPolicy, detachPolicy, isAttached, type PolicyType } from "./api.js";

export interface UserPolicyAttachmentProps {
  userName: string;
  policyName: string;
  /** `System` for a policy Alibaba Cloud manages. @default "Custom" */
  policyType?: PolicyType;
}
export interface UserPolicyAttachmentAttributes {
  userName: string;
  policyName: string;
  policyType: PolicyType;
}
/**
 * Attaches a policy to a {@link User}. Every prop is identity, so a change
 * replaces the attachment.
 */
export type UserPolicyAttachment = Resource<
  "Aliyun.RAM.UserPolicyAttachment",
  UserPolicyAttachmentProps,
  UserPolicyAttachmentAttributes
>;
export const UserPolicyAttachment = Resource<UserPolicyAttachment>(
  "Aliyun.RAM.UserPolicyAttachment",
);

const resolve = (p: UserPolicyAttachmentProps): UserPolicyAttachmentAttributes => ({
  userName: p.userName,
  policyName: p.policyName,
  policyType: p.policyType ?? "Custom",
});
const grantee = (p: UserPolicyAttachmentAttributes) => ({
  kind: "User" as const,
  name: p.userName,
});
export const userPolicyAttachmentProvider = provider(UserPolicyAttachment, (client) => ({
  stables: ["userName", "policyName", "policyType"],
  diff: ({ olds, news, output }) =>
    replacement<UserPolicyAttachmentProps>(
      { client, olds, news, output, identityDefaults: { policyType: "Custom" } },
      ["userName", "policyName", "policyType"],
    ),
  read: ({ olds, output }) =>
    Effect.gen(function* () {
      if (!output && !(olds?.userName && olds.policyName)) return;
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
