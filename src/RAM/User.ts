import { Unowned } from "alchemy/AdoptPolicy";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { z } from "zod";
import { optional, physical, provider, replacement } from "../Lifecycle.js";
import { readBack } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";
import { ramArn } from "../Arn.js";
import { checkName, detached } from "./api.js";

export interface UserProps {
  /** 1 to 64 letters, digits, `.`, `_` or `-`. Changing it replaces the user. @default generated */
  userName?: string;
  /** @default the user name */
  displayName?: string;
  comments?: string;
}
export interface UserAttributes {
  userId: string;
  userName: string;
  displayName: string;
  comments: string;
  arn: string;
}
/**
 * A RAM user without console login. Prefer a {@link Role}: a user only makes
 * sense for code outside Alibaba Cloud, which needs an {@link AccessKey}.
 */
export type User = Resource<"Aliyun.RAM.User", UserProps, UserAttributes>;
export const User = Resource<User>("Aliyun.RAM.User");

const schema = z.object({
  User: z.object({
    UserId: z.string(),
    UserName: z.string(),
    DisplayName: z.string().nullish(),
    Comments: z.string().nullish(),
  }),
});
const get = Effect.fn(function* (c: Client, userName: string) {
  const row = yield* optional(c.rpc("ram", "GetUser", { UserName: userName }, schema));
  if (!row) return;
  return {
    userId: row.User.UserId,
    userName: row.User.UserName,
    displayName: row.User.DisplayName ?? "",
    comments: row.User.Comments ?? "",
    arn: ramArn(yield* c.accountId, "user/" + row.User.UserName),
  };
});
export const userProvider = provider(User, (client) => ({
  stables: ["userId", "userName", "arn"],
  diff: ({ olds, news, output }) =>
    replacement<UserProps>({ client, olds, news, output }, ["userName"]),
  read: ({ output, olds }) =>
    Effect.gen(function* () {
      const name = output?.userName ?? olds?.userName;
      if (!name) return;
      const live = yield* get(yield* client(), name);
      return live && !output ? Unowned(live) : live;
    }),
  reconcile: ({ id, instanceId, news = {}, output }) =>
    Effect.gen(function* () {
      const c = yield* client();
      const userName = output?.userName ?? (yield* physical(id, instanceId, news.userName));
      yield* checkName("user name", userName, /^[A-Za-z0-9._-]{1,64}$/);
      const { displayName = userName, comments } = news;
      // A create that failed halfway leaves a user that state does not know yet.
      if (output ?? (yield* get(c, userName)))
        yield* c.rpc(
          "ram",
          "UpdateUser",
          { UserName: userName, NewDisplayName: displayName, NewComments: comments ?? "" },
          z.unknown(),
        );
      else
        yield* c.rpc(
          "ram",
          "CreateUser",
          { UserName: userName, DisplayName: displayName, Comments: comments },
          z.unknown(),
        );
      return yield* readBack(c, "RAM user " + userName, get(c, userName));
    }),
  delete: ({ output }) =>
    client().pipe(
      Effect.flatMap((c) =>
        detached(
          c,
          optional(c.rpc("ram", "DeleteUser", { UserName: output.userName }, z.unknown())),
        ),
      ),
      Effect.asVoid,
    ),
}));
