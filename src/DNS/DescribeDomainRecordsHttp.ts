import { Effect, Layer } from "effect";
import { z } from "zod";
import * as AliyunBindings from "../AliyunBindings.js";
import { invalid, type AliyunError } from "../Errors.js";
import { connectDomain, domainArn, domainLabel, type DomainTarget } from "./api.js";
import {
  DescribeDomainRecords,
  type DescribeDomainRecordsRequest,
  type DescribeDomainRecordsResult,
} from "./DescribeDomainRecords.js";

const TAG = "Aliyun.DNS.DescribeDomainRecords";
const schema = z.object({
  TotalCount: z.coerce.number(),
  DomainRecords: z.object({
    Record: z.array(
      z.object({
        RecordId: z.string(),
        RR: z.string(),
        Type: z.string(),
        Value: z.string(),
        TTL: z.coerce.number(),
        Line: z.string().default("default"),
        Priority: z.coerce.number().nullish(),
        Status: z.string().nullish(),
      }),
    ),
  }),
});
export const DescribeDomainRecordsHttp = Layer.effect(
  DescribeDomainRecords,
  Effect.gen(function* () {
    const bind = yield* AliyunBindings.Bind;
    return Effect.fn(function* (domain: DomainTarget) {
      const label = domainLabel(domain);
      const target = yield* connectDomain(domain);
      if (!globalThis.__ALCHEMY_RUNTIME__)
        yield* bind`${TAG}(${label})`({
          policyStatements: [
            {
              Effect: "Allow",
              Action: ["alidns:DescribeDomainRecords"],
              Resource: [domainArn(domain)],
            },
          ],
        });
      return (
        request: DescribeDomainRecordsRequest = {},
      ): Effect.Effect<DescribeDomainRecordsResult, AliyunError> =>
        Effect.gen(function* () {
          const { rr, type, value, line, status, pageNumber = 1, pageSize = 100 } = request;
          if (!Number.isInteger(pageNumber) || pageNumber < 1)
            return yield* invalid("The pageNumber of a list of records is a whole number from 1");
          if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500)
            return yield* invalid("The pageSize of a list of records is a whole number up to 500");
          const { c, domainName } = yield* target;
          const answer = yield* c.rpc(
            "alidns",
            "DescribeDomainRecords",
            {
              DomainName: domainName,
              // Without this mode a name also finds every longer one that contains it.
              SearchMode: "COMBINATION",
              RRKeyWord: rr,
              Type: type,
              ValueKeyWord: value,
              Line: line,
              Status: status,
              PageNumber: pageNumber,
              PageSize: pageSize,
            },
            schema,
          );
          return {
            records: answer.DomainRecords.Record.map((record) => ({
              recordId: record.RecordId,
              rr: record.RR,
              type: record.Type,
              value: record.Value,
              ttl: record.TTL,
              line: record.Line,
              ...(record.Type === "MX" && record.Priority != null
                ? { priority: record.Priority }
                : {}),
              enabled: record.Status?.toUpperCase() !== "DISABLE",
            })),
            totalCount: answer.TotalCount,
            pageNumber,
            pageSize,
          };
        }).pipe(Effect.withSpan(`${TAG}(${label})`));
    });
  }),
);
