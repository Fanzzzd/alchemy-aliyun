import { Unowned } from "alchemy/AdoptPolicy";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { z } from "zod";
import { crArn } from "../Arn.js";
import { invalid } from "../Errors.js";
import { optional, physical, provider, replacement } from "../Lifecycle.js";
import { readBack } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";
import type { AliyunRegion } from "../Region.js";
import { accepted, repoType } from "./api.js";

export interface NamespaceProps {
  /** The `cri-` ID of an Enterprise Edition instance. Changing it replaces the namespace. */
  instanceId: string;
  /**
   * 2 to 120 lower-case letters or digits, with `_`, `-` or `.` in between. Changing it
   * replaces the namespace. @default generated
   */
  namespaceName?: string;
  /** Changing it replaces the namespace. @default the region of the credentials */
  region?: AliyunRegion;
  /** Create a repository when an image is pushed to one that does not exist. @default false */
  autoCreateRepo?: boolean;
  /** Who can pull from repositories created that way. @default "PRIVATE" */
  defaultRepoType?: "PUBLIC" | "PRIVATE";
}
export interface NamespaceAttributes {
  instanceId: string;
  namespaceName: string;
  namespaceId: string;
  region: string;
  /** Its ACS resource name. RAM matches repositories below it, `<arn>/<repository>`. */
  arn: string;
  /** The ACS resource name of the instance. */
  instanceArn: string;
  autoCreateRepo: boolean;
  defaultRepoType: "PUBLIC" | "PRIVATE";
}
/**
 * A namespace of a Container Registry Enterprise Edition instance.
 * It can only be deleted when no repository is left in it.
 */
export type Namespace = Resource<"Aliyun.CR.Namespace", NamespaceProps, NamespaceAttributes>;
export const Namespace = Resource<Namespace>("Aliyun.CR.Namespace");

const schema = accepted.extend({
  NamespaceId: z.string(),
  AutoCreateRepo: z.boolean().default(false),
  DefaultRepoType: repoType.default("PRIVATE"),
});
const get = Effect.fn(function* (c: Client, instanceId: string, namespaceName: string) {
  const row = yield* optional(
    c.rpc("cr", "GetNamespace", { InstanceId: instanceId, NamespaceName: namespaceName }, schema),
  );
  if (!row) return;
  const accountId = yield* c.accountId;
  return {
    instanceId,
    namespaceName,
    namespaceId: row.NamespaceId,
    region: c.region,
    arn: crArn(c.region, accountId, `repository/${instanceId}/${namespaceName}`),
    instanceArn: crArn(c.region, accountId, "instance/" + instanceId),
    autoCreateRepo: row.AutoCreateRepo,
    defaultRepoType: row.DefaultRepoType,
  };
});
export const namespaceProvider = provider(Namespace, (client) => ({
  stables: ["instanceId", "namespaceName", "namespaceId", "region", "arn", "instanceArn"],
  diff: ({ olds, news, output }) =>
    replacement<NamespaceProps>({ client, olds, news, output }, ["instanceId", "namespaceName"]),
  read: ({ output, olds }) =>
    Effect.gen(function* () {
      const { instanceId, namespaceName } = output ?? olds ?? {};
      if (!instanceId || !namespaceName) return;
      const c = yield* client(output?.region ?? olds?.region);
      const live = yield* get(c, instanceId, namespaceName);
      return live && !output ? Unowned(live) : live;
    }),
  reconcile: ({ id, instanceId: instance, news, output }) =>
    Effect.gen(function* () {
      const c = yield* client(news.region);
      const { instanceId, defaultRepoType = "PRIVATE" } = news;
      const autoCreateRepo = news.autoCreateRepo === true;
      const namespaceName =
        output?.namespaceName ?? (yield* physical(id, instance, news.namespaceName));
      if (!/^(?=.{2,120}$)[a-z0-9]+(?:[._-]+[a-z0-9]+)*$/.test(namespaceName))
        return yield* invalid(
          "A namespace has 2 to 120 lower-case letters or digits, with _, - or . in between",
        );
      // A create that failed halfway leaves a namespace that state does not know yet.
      const live = output ?? (yield* get(c, instanceId, namespaceName));
      yield* c.rpc(
        "cr",
        live ? "UpdateNamespace" : "CreateNamespace",
        {
          InstanceId: instanceId,
          NamespaceName: namespaceName,
          AutoCreateRepo: autoCreateRepo,
          DefaultRepoType: defaultRepoType,
        },
        accepted,
      );
      return yield* readBack(
        c,
        "CR namespace " + namespaceName,
        get(c, instanceId, namespaceName),
        (row) => row.autoCreateRepo === autoCreateRepo && row.defaultRepoType === defaultRepoType,
      );
    }),
  delete: ({ output: { region, instanceId, namespaceName } }) =>
    client(region).pipe(
      Effect.flatMap((c) =>
        optional(
          c.rpc(
            "cr",
            "DeleteNamespace",
            { InstanceId: instanceId, NamespaceName: namespaceName },
            accepted,
          ),
        ),
      ),
      Effect.asVoid,
    ),
}));
