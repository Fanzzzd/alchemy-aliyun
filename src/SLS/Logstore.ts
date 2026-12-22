import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { z } from "zod";
import { slsArn } from "../Arn.js";
import { invalid } from "../Errors.js";
import { makingRoom, optional, physical, provider, replacement } from "../Lifecycle.js";
import { readBack, whilePropagating } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";
import type { AliyunRegion } from "../Region.js";
import { checkNames, isUnknownParent, logstoreResource } from "./api.js";

const modes = z.enum(["standard", "query"]);
export interface LogstoreProps {
  /** Changing it replaces the logstore. */
  projectName: string;
  /** 2 to 63 lowercase letters, digits, `-` or `_`. Changing it replaces the logstore. @default generated */
  logstoreName?: string;
  /** The region of the project. Changing it replaces the logstore. @default the region of the credentials */
  region?: AliyunRegion;
  /** Days to keep logs, from 1 to 3650. 3650 keeps them forever. @default 30 */
  ttl?: number;
  /** Days of `ttl` in hot storage, at least 7. The rest is infrequent access storage. @default all of them */
  hotTtl?: number;
  /** Days in infrequent access storage, at least 30, after which logs are archived. */
  infrequentAccessTtl?: number;
  /**
   * Shards to start with. Log Service cannot change the number later in one step, so
   * a change of this prop fails. Use `autoSplit` to grow. @default 2
   */
  shardCount?: number;
  /** Split a shard that gets too much data. @default false */
  autoSplit?: boolean;
  /** Most shards that `autoSplit` may create, up to 256. @default 64 */
  maxSplitShard?: number;
  /** `query` indexes at half the price and has no SQL analysis. @default "standard" */
  mode?: z.infer<typeof modes>;
  /** Accept logs from browsers without a signature. @default false */
  enableTracking?: boolean;
  /** Add the public IP of the sender and the time of arrival to every log. @default false */
  appendMeta?: boolean;
}
export interface LogstoreAttributes {
  projectName: string;
  logstoreName: string;
  region: string;
  arn: string;
  ttl: number;
  /** How many shards there are now. */
  shardCount: number;
}
/** Where a {@link Project} keeps logs of one kind. Searching them needs an {@link Index}. */
export type Logstore = Resource<"Aliyun.SLS.Logstore", LogstoreProps, LogstoreAttributes>;
export const Logstore = Resource<Logstore>("Aliyun.SLS.Logstore");

const schema = z.object({ logstoreName: z.string(), ttl: z.number(), shardCount: z.number() });
const get = Effect.fn(function* (c: Client, projectName: string, logstoreName: string) {
  yield* checkNames(projectName, logstoreName);
  const row = yield* optional(
    c.sls("GetLogStore", "GET", "/logstores/" + logstoreName, schema, { project: projectName }),
  );
  return (
    row && {
      projectName,
      logstoreName,
      region: c.region,
      arn: slsArn(c.region, yield* c.accountId, logstoreResource(projectName, logstoreName)),
      ttl: row.ttl,
      shardCount: row.shardCount,
    }
  );
});
export const logstoreProvider = provider(Logstore, (client) => ({
  stables: ["projectName", "logstoreName", "region", "arn"],
  diff: ({ olds, news, output }) =>
    replacement<LogstoreProps>({ client, olds, news, output }, [
      "projectName",
      "logstoreName",
    ]).pipe(
      // A project that is replaced under its name takes the old logstore with it.
      Effect.flatMap((diff) =>
        makingRoom(diff, { client, olds, news, output }, ["projectName", "logstoreName"]),
      ),
    ),
  read: ({ output, olds, previous }) =>
    Effect.gen(function* () {
      const { projectName, logstoreName } = output ?? olds ?? {};
      if (!projectName || !logstoreName) return;
      const c = yield* client(output?.region ?? olds?.region);
      const live = yield* get(c, projectName, logstoreName);
      return live && !output ? unownedUnlessPrevious(live, previous, "arn") : live;
    }),
  reconcile: ({ id, instanceId, news, olds, output }) =>
    Effect.gen(function* () {
      const c = yield* client(news.region);
      const { projectName: project, ttl = 30, shardCount = 2 } = news;
      const logstoreName =
        output?.logstoreName ?? (yield* physical(id, instanceId, news.logstoreName));
      if (output && olds && (olds.shardCount ?? 2) !== shardCount)
        return yield* invalid(
          "Log Service cannot change shardCount after the creation of a logstore. Split its shards or set autoSplit",
        );
      const settings = {
        logstoreName,
        ttl,
        hot_ttl: news.hotTtl,
        infrequentAccessTTL: news.infrequentAccessTtl,
        autoSplit: news.autoSplit === true,
        maxSplitShard: news.maxSplitShard ?? 64,
        mode: news.mode ?? "standard",
        enable_tracking: news.enableTracking === true,
        appendMeta: news.appendMeta === true,
      };
      // A create that failed halfway leaves a logstore that state does not know yet.
      const live = output ?? (yield* get(c, project, logstoreName));
      yield* live
        ? c.sls("UpdateLogStore", "PUT", "/logstores/" + logstoreName, z.unknown(), {
            project,
            json: settings,
          })
        : whilePropagating(
            c,
            c.sls("CreateLogStore", "POST", "/logstores", z.unknown(), {
              project,
              json: { ...settings, shardCount },
            }),
            isUnknownParent,
          );
      return yield* readBack(
        c,
        "SLS logstore " + logstoreName,
        get(c, project, logstoreName),
        (logstore) => logstore.ttl === ttl,
      );
    }),
  delete: ({ output }) =>
    client(output.region).pipe(
      Effect.flatMap((c) =>
        optional(
          c.sls("DeleteLogStore", "DELETE", "/logstores/" + output.logstoreName, z.unknown(), {
            project: output.projectName,
          }),
        ),
      ),
      Effect.asVoid,
    ),
}));
