import { Unowned } from "alchemy/AdoptPolicy";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { z } from "zod";
import { optional, provider, replacement } from "../Lifecycle.js";
import { isUnknownEntity, whilePropagating } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";
import { existing } from "./api.js";

export interface GroupMembershipProps {
  groupName: string;
  userName: string;
}
export type GroupMembershipAttributes = GroupMembershipProps;
/**
 * Makes a {@link User} a member of a {@link Group}. Both props are identity, so
 * a change replaces the membership. Other members of the group stay untouched.
 */
export type GroupMembership = Resource<
  "Aliyun.RAM.GroupMembership",
  GroupMembershipProps,
  GroupMembershipAttributes
>;
export const GroupMembership = Resource<GroupMembership>("Aliyun.RAM.GroupMembership");

const request = (m: GroupMembershipAttributes) => ({
  GroupName: m.groupName,
  UserName: m.userName,
});
const groups = z.object({
  Groups: z.object({ Group: z.array(z.object({ GroupName: z.string() })).default([]) }),
});
/** RAM returns every group of a user in one page, but the members of a group in several. */
const isMember = (c: Client, m: GroupMembershipAttributes) =>
  optional(c.rpc("ram", "ListGroupsForUser", { UserName: m.userName }, groups)).pipe(
    Effect.map((r) => Boolean(r?.Groups.Group.some((g) => g.GroupName === m.groupName))),
  );
export const groupMembershipProvider = provider(GroupMembership, (client) => ({
  stables: ["groupName", "userName"],
  diff: ({ olds, news, output }) =>
    replacement<GroupMembershipProps>({ client, olds, news, output }, ["groupName", "userName"]),
  read: ({ olds, output }) =>
    Effect.gen(function* () {
      if (!output && !(olds?.groupName && olds.userName)) return;
      const { groupName, userName } = output ?? olds;
      const membership = { groupName, userName };
      if (!(yield* isMember(yield* client(), membership))) return;
      return output ? membership : Unowned(membership);
    }),
  reconcile: ({ news: { groupName, userName } }) =>
    Effect.gen(function* () {
      const c = yield* client();
      const membership = { groupName, userName };
      yield* whilePropagating(
        c,
        existing(c.rpc("ram", "AddUserToGroup", request(membership), z.unknown())),
        isUnknownEntity,
      );
      return membership;
    }),
  delete: ({ output }) =>
    client().pipe(
      Effect.flatMap((c) =>
        optional(c.rpc("ram", "RemoveUserFromGroup", request(output), z.unknown())),
      ),
      Effect.asVoid,
    ),
}));
