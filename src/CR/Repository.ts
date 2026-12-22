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
import { accepted, repoType as repoTypeSchema } from "./api.js";

export interface RepositoryProps {
  /** The `cri-` ID of an Enterprise Edition instance. Changing it replaces the repository. */
  instanceId: string;
  /** The namespace it is in. Changing it replaces the repository. */
  namespaceName: string;
  /**
   * 2 to 64 lower-case letters or digits, with `_`, `-`, `.` or `/` in between.
   * Changing it replaces the repository. @default generated
   */
  repoName?: string;
  /** Changing it replaces the repository. @default the region of the credentials */
  region?: AliyunRegion;
  /** Who can pull from it. @default "PRIVATE" */
  repoType?: "PUBLIC" | "PRIVATE";
  /** What it is for, 1 to 100 characters. @default its name */
  summary?: string;
  /** A longer description, in Markdown. */
  detail?: string;
  /** Refuse to push another image to a tag that exists. @default false */
  tagImmutability?: boolean;
}
export interface RepositoryAttributes {
  instanceId: string;
  namespaceName: string;
  repoName: string;
  repoId: string;
  region: string;
  /** Its ACS resource name, for RAM actions such as `cr:PullRepository`. */
  arn: string;
  /** The ACS resource name of the instance. */
  instanceArn: string;
  repoType: "PUBLIC" | "PRIVATE";
  summary: string;
  detail: string;
  tagImmutability: boolean;
}
/**
 * An image repository of a Container Registry Enterprise Edition instance.
 * Deleting it deletes its images.
 */
export type Repository = Resource<"Aliyun.CR.Repository", RepositoryProps, RepositoryAttributes>;
export const Repository = Resource<Repository>("Aliyun.CR.Repository");

type Place = { instanceId: string; namespaceName: string; repoName: string };
const schema = accepted.extend({
  RepoId: z.string(),
  RepoType: repoTypeSchema,
  Summary: z.string().default(""),
  Detail: z.string().default(""),
  TagImmutability: z.boolean().default(false),
});
const get = Effect.fn(function* (c: Client, { instanceId, namespaceName, repoName }: Place) {
  const row = yield* optional(
    c.rpc(
      "cr",
      "GetRepository",
      { InstanceId: instanceId, RepoNamespaceName: namespaceName, RepoName: repoName },
      schema,
    ),
  );
  if (!row) return;
  const accountId = yield* c.accountId;
  return {
    instanceId,
    namespaceName,
    repoName,
    repoId: row.RepoId,
    region: c.region,
    arn: crArn(c.region, accountId, `repository/${instanceId}/${namespaceName}/${repoName}`),
    instanceArn: crArn(c.region, accountId, "instance/" + instanceId),
    repoType: row.RepoType,
    summary: row.Summary,
    detail: row.Detail,
    tagImmutability: row.TagImmutability,
  };
});
export const repositoryProvider = provider(Repository, (client) => ({
  stables: ["instanceId", "namespaceName", "repoName", "repoId", "region", "arn", "instanceArn"],
  diff: ({ olds, news, output }) =>
    replacement<RepositoryProps>({ client, olds, news, output }, [
      "instanceId",
      "namespaceName",
      "repoName",
    ]),
  read: ({ output, olds }) =>
    Effect.gen(function* () {
      const { instanceId, namespaceName, repoName } = output ?? olds ?? {};
      if (!instanceId || !namespaceName || !repoName) return;
      const c = yield* client(output?.region ?? olds?.region);
      const live = yield* get(c, { instanceId, namespaceName, repoName });
      return live && !output ? Unowned(live) : live;
    }),
  reconcile: ({ id, instanceId: instance, news, output }) =>
    Effect.gen(function* () {
      const c = yield* client(news.region);
      const { instanceId, namespaceName, repoType = "PRIVATE", detail = "" } = news;
      const tagImmutability = news.tagImmutability === true;
      const repoName = output?.repoName ?? (yield* physical(id, instance, news.repoName));
      if (!/^(?=.{2,64}$)[a-z0-9]+(?:[._/-]+[a-z0-9]+)*$/.test(repoName))
        return yield* invalid(
          "A repository has 2 to 64 lower-case letters or digits, with _, -, . or / in between",
        );
      const summary = news.summary ?? repoName;
      if (!/^.{1,100}$/s.test(summary))
        return yield* invalid("The summary of a repository has 1 to 100 characters");
      const place = { instanceId, namespaceName, repoName };
      // A create that failed halfway leaves a repository that state does not know yet.
      const live = output ?? (yield* get(c, place));
      const settings = {
        InstanceId: instanceId,
        RepoType: repoType,
        Summary: summary,
        Detail: detail,
        TagImmutability: tagImmutability,
      };
      yield* live
        ? c.rpc("cr", "UpdateRepository", { ...settings, RepoId: live.repoId }, accepted)
        : c.rpc(
            "cr",
            "CreateRepository",
            {
              ...settings,
              RepoNamespaceName: namespaceName,
              RepoName: repoName,
            },
            accepted,
          );
      return yield* readBack(
        c,
        "CR repository " + repoName,
        get(c, place),
        (row) =>
          row.repoType === repoType &&
          row.summary === summary &&
          row.detail === detail &&
          row.tagImmutability === tagImmutability,
      );
    }),
  delete: ({ output: { region, instanceId, repoId } }) =>
    client(region).pipe(
      Effect.flatMap((c) =>
        optional(
          c.rpc("cr", "DeleteRepository", { InstanceId: instanceId, RepoId: repoId }, accepted),
        ),
      ),
      Effect.asVoid,
    ),
}));
