import { Unowned } from "alchemy/AdoptPolicy";
import { Resource } from "alchemy/Resource";
import { Effect } from "effect";
import { z } from "zod";
import { invalid } from "../Errors.js";
import { makingRoom, optional, provider, replacement } from "../Lifecycle.js";
import { readBack, whilePropagating } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";
import type { AliyunRegion } from "../Region.js";
import { checkNames, isUnknownParent } from "./api.js";

/** Where words end, unless an index says otherwise. */
export const DEFAULT_TOKENS: readonly string[] = [...("," + " '\";=()[]{}?@&<>/:\n\t\r")];
interface Words {
  /** Characters that separate words. @default DEFAULT_TOKENS */
  token?: readonly string[];
  /** @default false */
  caseSensitive?: boolean;
  /** Whether the text has Chinese, which does not separate its words. @default false */
  chinese?: boolean;
}
/** Search in whole logs. Without `includeKeys` and `excludeKeys` it covers every field. */
export interface LineIndex extends Words {
  includeKeys?: readonly string[];
  excludeKeys?: readonly string[];
}
/** Search and analyze one field. */
export interface KeyIndex extends Words {
  type: "text" | "long" | "double" | "json";
  /** Another name for the field in queries. */
  alias?: string;
  /** Allow SQL analysis of the field. @default true */
  docValue?: boolean;
}
export interface IndexProps {
  /** Changing it replaces the index. */
  projectName: string;
  /** Changing it replaces the index. */
  logstoreName: string;
  /** The region of the project. Changing it replaces the index. @default the region of the credentials */
  region?: AliyunRegion;
  /** An index needs a `line`, `keys` or both. */
  line?: LineIndex;
  keys?: Record<string, KeyIndex>;
  /** Longest part of a field, in bytes, that analysis uses, from 64 to 16384. @default 2048 */
  maxTextLen?: number;
}
export interface IndexAttributes {
  projectName: string;
  logstoreName: string;
  region: string;
  /** The fields that have an index of their own, sorted. */
  indexedKeys: string[];
  /** Whether whole logs have an index. */
  fullText: boolean;
}
/** The one index of a {@link Logstore}. It covers logs that arrive after its creation. */
export type Index = Resource<"Aliyun.SLS.Index", IndexProps, IndexAttributes>;
export const Index = Resource<Index>("Aliyun.SLS.Index");

const schema = z.object({
  line: z.unknown().optional(),
  keys: z.record(z.string(), z.unknown()).nullish(),
});
const pathOf = (logstoreName: string) => `/logstores/${logstoreName}/index`;
const get = Effect.fn(function* (c: Client, projectName: string, logstoreName: string) {
  yield* checkNames(projectName, logstoreName);
  const row = yield* optional(
    c.sls("GetIndex", "GET", pathOf(logstoreName), schema, { project: projectName }),
  );
  return (
    row && {
      projectName,
      logstoreName,
      region: c.region,
      indexedKeys: Object.keys(row.keys ?? {}).toSorted(),
      fullText: Boolean(row.line),
    }
  );
});
const wordsOf = ({ token = DEFAULT_TOKENS, caseSensitive, chinese }: Words) => ({
  token,
  caseSensitive: caseSensitive === true,
  chn: chinese === true,
});
const bodyOf = ({ line, keys, maxTextLen = 2048 }: IndexProps) => ({
  line: line && {
    ...wordsOf(line),
    include_keys: line.includeKeys,
    exclude_keys: line.excludeKeys,
  },
  keys:
    keys &&
    Object.fromEntries(
      Object.entries(keys).map(([name, key]) => [
        name,
        {
          type: key.type,
          // Numbers have no words.
          ...(key.type === "text" || key.type === "json" ? wordsOf(key) : {}),
          alias: key.alias ?? "",
          doc_value: key.docValue !== false,
        },
      ]),
    ),
  max_text_len: maxTextLen,
});
export const indexProvider = provider(Index, (client) => ({
  stables: ["projectName", "logstoreName", "region"],
  diff: ({ olds, news, output }) =>
    replacement<IndexProps>({ client, olds, news, output }, ["projectName", "logstoreName"]).pipe(
      // A logstore or project that is replaced under its name takes the old index with it.
      Effect.flatMap((diff) =>
        makingRoom(diff, { client, olds, news, output }, ["projectName", "logstoreName"]),
      ),
    ),
  read: ({ output, olds }) =>
    Effect.gen(function* () {
      const { projectName, logstoreName } = output ?? olds ?? {};
      if (!projectName || !logstoreName) return;
      const c = yield* client(output?.region ?? olds?.region);
      const live = yield* get(c, projectName, logstoreName);
      return live && !output ? Unowned(live) : live;
    }),
  reconcile: ({ news, output }) =>
    Effect.gen(function* () {
      const c = yield* client(news.region);
      const { projectName: project, logstoreName } = news;
      const indexedKeys = Object.keys(news.keys ?? {}).toSorted();
      if (!news.line && !indexedKeys.length)
        return yield* invalid("An index needs a line, keys or both");
      if (news.line?.includeKeys && news.line.excludeKeys)
        return yield* invalid("Set either includeKeys or excludeKeys of an index");
      const live = output ?? (yield* get(c, project, logstoreName));
      const request = { project, json: bodyOf(news) };
      yield* live
        ? c.sls("UpdateIndex", "PUT", pathOf(logstoreName), z.unknown(), request)
        : whilePropagating(
            c,
            c.sls("CreateIndex", "POST", pathOf(logstoreName), z.unknown(), request),
            isUnknownParent,
          );
      return yield* readBack(
        c,
        "The index of SLS logstore " + logstoreName,
        get(c, project, logstoreName),
        (index) =>
          index.fullText === Boolean(news.line) &&
          index.indexedKeys.join("\n") === indexedKeys.join("\n"),
      );
    }),
  delete: ({ output }) =>
    client(output.region).pipe(
      Effect.flatMap((c) =>
        optional(
          c.sls("DeleteIndex", "DELETE", pathOf(output.logstoreName), z.unknown(), {
            project: output.projectName,
          }),
        ),
      ),
      Effect.asVoid,
    ),
}));
