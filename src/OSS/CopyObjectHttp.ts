import { Effect, Layer } from "effect";
import { z } from "zod";
import * as AliyunBindings from "../AliyunBindings.js";
import { invalid, type AliyunError } from "../Errors.js";
import { pathOf } from "../Protocol/common.js";
import { decode } from "../Protocol/xml.js";
import { bucketLabel, grantsOn, locate, type BucketTarget } from "./BindingHttp.js";
import {
  CopyObject,
  type CopyObjectOptions,
  type CopyObjectRequest,
  type CopyObjectResult,
} from "./CopyObject.js";
import { settingHeaders, unquote } from "./object.js";

const TAG = "Aliyun.OSS.CopyObject";
const schema = z.object({
  CopyObjectResult: z.object({ ETag: z.string(), LastModified: z.string() }),
});
export const CopyObjectHttp = Layer.effect(
  CopyObject,
  Effect.gen(function* () {
    const bind = yield* AliyunBindings.Bind;
    return Effect.fn(function* (
      source: BucketTarget,
      destination: BucketTarget,
      options: CopyObjectOptions = {},
    ) {
      const versioned = options.versioned === true;
      const from = yield* locate(source);
      const to = yield* locate(destination);
      const resolve = yield* AliyunBindings.makeClientResolver;
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const [first, second] = AliyunBindings.sortResourcesByLogicalId(
          [source, destination].map((bucket) => ({ LogicalId: bucketLabel(bucket) })),
        );
        const origin = bucketLabel(source) + (versioned ? "; versioned" : "");
        // The label names the source and the option, or bindings that differ in
        // them would share one label and the last would drop the others' grants.
        yield* bind`${TAG}(${first.LogicalId}, ${second.LogicalId}; from ${origin})`({
          policyStatements: [
            ...grantsOn(source, [{ action: "oss:GetObject", on: "objects" }]),
            ...(versioned
              ? grantsOn(source, [{ action: "oss:GetObjectVersion", on: "objects" }])
              : []),
            ...grantsOn(destination, [{ action: "oss:PutObject", on: "objects" }]),
          ],
        });
      }
      return (request: CopyObjectRequest): Effect.Effect<CopyObjectResult, AliyunError> =>
        Effect.gen(function* () {
          const [origin, target] = [yield* from, yield* to];
          const c = yield* resolve(target.region);
          if ((origin.region ?? c.region) !== c.region)
            return yield* invalid("OSS copies objects only between buckets of one region");
          const headers: Record<string, string> = {
            "x-oss-copy-source":
              `/${origin.name}/${pathOf(request.sourceKey)}` +
              (request.sourceVersionId
                ? "?versionId=" + encodeURIComponent(request.sourceVersionId)
                : ""),
          };
          if (request.replaceSettings) {
            Object.assign(headers, yield* settingHeaders(request.replaceSettings));
            headers["x-oss-metadata-directive"] = "REPLACE";
          }
          if (request.forbidOverwrite) headers["x-oss-forbid-overwrite"] = "true";
          const { CopyObjectResult: result } = yield* c
            .oss(
              target.name,
              "PUT",
              {},
              { key: request.key, headers, retry: !request.forbidOverwrite },
            )
            .pipe(Effect.flatMap((r) => decode(schema, r.text, true)));
          return { etag: unquote(result.ETag), lastModified: result.LastModified };
        }).pipe(Effect.withSpan(`${TAG}(${bucketLabel(source)}, ${bucketLabel(destination)})`));
    });
  }),
);
