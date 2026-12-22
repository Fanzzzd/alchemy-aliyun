import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { z } from "zod";
import { slsArn } from "../Arn.js";
import { invalid } from "../Errors.js";
import { makingRoom, optional, physical, provider, replacement } from "../Lifecycle.js";
import { readBack } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";
import { endpointHost, type AliyunRegion } from "../Region.js";
import { checkNames } from "./api.js";

const redundancy = z.enum(["LRS", "ZRS"]);
export interface ProjectProps {
  /**
   * 3 to 63 lowercase letters, digits or `-`. No other account may use the same name
   * in the region. Changing it replaces the project. @default generated
   */
  projectName?: string;
  /** Changing it replaces the project. @default the region of the credentials */
  region?: AliyunRegion;
  description?: string;
  /** Keep the logs in one zone or in several. Changing it replaces the project. @default "LRS" */
  dataRedundancyType?: z.infer<typeof redundancy>;
  /**
   * Delete the project for good at once, even if it has a recycle bin. Without it,
   * Log Service follows the setting of the project. @default false
   */
  forceDelete?: boolean;
}
export interface ProjectAttributes {
  projectName: string;
  region: string;
  arn: string;
  description: string;
  /** The host that serves the logs of this project. */
  endpoint: string;
  /** Whether the logs are in one zone or in several. */
  dataRedundancyType?: z.infer<typeof redundancy>;
}
/**
 * A project of Simple Log Service, which holds logstores. Deleting it deletes all of
 * its logs.
 */
export type Project = Resource<"Aliyun.SLS.Project", ProjectProps, ProjectAttributes>;
export const Project = Resource<Project>("Aliyun.SLS.Project");

const schema = z.object({
  projectName: z.string(),
  description: z.string().default(""),
  dataRedundancyType: redundancy.optional().catch(undefined),
});
const get = Effect.fn(function* (c: Client, projectName: string) {
  yield* checkNames(projectName);
  const row = yield* optional(c.sls("GetProject", "GET", "/", schema, { project: projectName }));
  return (
    row && {
      projectName,
      region: c.region,
      arn: slsArn(c.region, yield* c.accountId, "project/" + projectName),
      description: row.description,
      endpoint: endpointHost.sls(c.region, projectName),
      ...(row.dataRedundancyType ? { dataRedundancyType: row.dataRedundancyType } : {}),
    }
  );
});
export const projectProvider = provider(Project, (client) => ({
  stables: ["projectName", "region", "arn", "endpoint", "dataRedundancyType"],
  diff: ({ olds, news, output }) =>
    replacement<ProjectProps>(
      { client, olds, news, output, identityDefaults: { dataRedundancyType: "LRS" } },
      ["projectName", "dataRedundancyType"],
    ).pipe(
      Effect.flatMap((diff) => makingRoom(diff, { client, olds, news, output }, ["projectName"])),
    ),
  read: ({ output, olds, previous }) =>
    Effect.gen(function* () {
      const name = output?.projectName ?? olds?.projectName;
      if (!name) return;
      const live = yield* get(yield* client(output?.region ?? olds?.region), name);
      return live && !output ? unownedUnlessPrevious(live, previous, "arn") : live;
    }),
  reconcile: ({ id, instanceId, news = {}, output }) =>
    Effect.gen(function* () {
      const c = yield* client(news.region);
      const projectName =
        output?.projectName ?? (yield* physical(id, instanceId, news.projectName));
      const { description = "", dataRedundancyType } = news;
      // A create that failed halfway leaves a project that state does not know yet.
      const live = output ?? (yield* get(c, projectName));
      const redundant = live?.dataRedundancyType;
      if (redundant && dataRedundancyType && redundant !== dataRedundancyType)
        return yield* invalid(
          `SLS project ${projectName} exists with dataRedundancyType ${redundant}, which cannot change. Use another projectName, or delete it first`,
        );
      yield* live
        ? c.sls("UpdateProject", "PUT", "/", z.unknown(), {
            project: projectName,
            json: { description },
          })
        : c.sls("CreateProject", "POST", "/", z.unknown(), {
            json: { projectName, description, dataRedundancyType },
          });
      return yield* readBack(
        c,
        "SLS project " + projectName,
        get(c, projectName),
        (project) => project.description === description,
      );
    }),
  delete: ({ olds, output }) =>
    client(output.region).pipe(
      Effect.flatMap((c) =>
        optional(
          c.sls("DeleteProject", "DELETE", "/", z.unknown(), {
            project: output.projectName,
            // Only `true` skips the recycle bin. Text from an untyped caller does not.
            query: olds?.forceDelete === true ? { forceDelete: true } : undefined,
          }),
        ),
      ),
      Effect.asVoid,
    ),
}));
