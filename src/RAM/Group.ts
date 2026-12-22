import { Unowned } from "alchemy/AdoptPolicy";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { z } from "zod";
import { ramArn } from "../Arn.js";
import { optional, physical, provider, replacement } from "../Lifecycle.js";
import { readBack } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";
import { checkName, detached } from "./api.js";

export interface GroupProps {
  /** 1 to 64 letters, digits, `.`, `_` or `-`. Changing it replaces the group. @default generated */
  groupName?: string;
  comments?: string;
}
export interface GroupAttributes {
  groupId: string;
  groupName: string;
  comments: string;
  arn: string;
}
/**
 * A RAM user group. Its members get every policy attached to it, so a team
 * needs one {@link GroupPolicyAttachment} instead of one per user.
 *
 * ```ts
 * const group = yield* Aliyun.RAM.Group("Operators", {});
 * yield* Aliyun.RAM.GroupPolicyAttachment("OperatorsLogs", {
 *   groupName: group.groupName,
 *   policyName: "AliyunLogReadOnlyAccess",
 *   policyType: "System",
 * });
 * yield* Aliyun.RAM.GroupMembership("OperatorsRobot", {
 *   groupName: group.groupName,
 *   userName: robot.userName,
 * });
 * ```
 */
export type Group = Resource<"Aliyun.RAM.Group", GroupProps, GroupAttributes>;
export const Group = Resource<Group>("Aliyun.RAM.Group");

const schema = z.object({
  Group: z.object({
    GroupId: z.string(),
    GroupName: z.string(),
    Comments: z.string().nullish(),
  }),
});
const get = Effect.fn(function* (c: Client, groupName: string) {
  const row = yield* optional(c.rpc("ram", "GetGroup", { GroupName: groupName }, schema));
  if (!row) return;
  return {
    groupId: row.Group.GroupId,
    groupName: row.Group.GroupName,
    comments: row.Group.Comments ?? "",
    arn: ramArn(yield* c.accountId, "group/" + row.Group.GroupName),
  };
});
export const groupProvider = provider(Group, (client) => ({
  stables: ["groupId", "groupName", "arn"],
  diff: ({ olds, news, output }) =>
    replacement<GroupProps>({ client, olds, news, output }, ["groupName"]),
  read: ({ output, olds }) =>
    Effect.gen(function* () {
      const name = output?.groupName ?? olds?.groupName;
      if (!name) return;
      const live = yield* get(yield* client(), name);
      return live && !output ? Unowned(live) : live;
    }),
  reconcile: ({ id, instanceId, news = {}, output }) =>
    Effect.gen(function* () {
      const c = yield* client();
      const groupName = output?.groupName ?? (yield* physical(id, instanceId, news.groupName));
      yield* checkName("group name", groupName, /^[A-Za-z0-9._-]{1,64}$/);
      const { comments } = news;
      // A create that failed halfway leaves a group that state does not know yet.
      if (output ?? (yield* get(c, groupName)))
        yield* c.rpc(
          "ram",
          "UpdateGroup",
          { GroupName: groupName, NewComments: comments ?? "" },
          z.unknown(),
        );
      else
        yield* c.rpc(
          "ram",
          "CreateGroup",
          { GroupName: groupName, Comments: comments },
          z.unknown(),
        );
      return yield* readBack(c, "RAM group " + groupName, get(c, groupName));
    }),
  delete: ({ output }) =>
    client().pipe(
      Effect.flatMap((c) =>
        detached(
          c,
          optional(c.rpc("ram", "DeleteGroup", { GroupName: output.groupName }, z.unknown())),
        ),
      ),
      Effect.asVoid,
    ),
}));
