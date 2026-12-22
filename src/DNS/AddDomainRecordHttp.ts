import { Effect, Layer } from "effect";
import { z } from "zod";
import * as AliyunBindings from "../AliyunBindings.js";
import { invalid, type AliyunError } from "../Errors.js";
import {
  AddDomainRecord,
  type AddDomainRecordRequest,
  type AddDomainRecordResult,
} from "./AddDomainRecord.js";
import { connectDomain, domainArn, domainLabel, type DomainTarget } from "./api.js";

const TAG = "Aliyun.DNS.AddDomainRecord";
export const AddDomainRecordHttp = Layer.effect(
  AddDomainRecord,
  Effect.gen(function* () {
    const bind = yield* AliyunBindings.Bind;
    return Effect.fn(function* (domain: DomainTarget) {
      const label = domainLabel(domain);
      const target = yield* connectDomain(domain);
      if (!globalThis.__ALCHEMY_RUNTIME__)
        yield* bind`${TAG}(${label})`({
          policyStatements: [
            { Effect: "Allow", Action: ["alidns:AddDomainRecord"], Resource: [domainArn(domain)] },
          ],
        });
      return (request: AddDomainRecordRequest): Effect.Effect<AddDomainRecordResult, AliyunError> =>
        Effect.gen(function* () {
          const { rr, type, value, ttl = 600, priority = 10, line = "default" } = request;
          if (!rr.trim() || !type.trim() || !value.trim())
            return yield* invalid("A DNS record needs a name, a type and a value");
          if (!Number.isInteger(ttl) || ttl < 1 || ttl > 86_400)
            return yield* invalid("The ttl of a DNS record is a whole number from 1 to 86400");
          if (type === "MX" && !(Number.isInteger(priority) && priority >= 1 && priority <= 50))
            return yield* invalid("The priority of an MX record is a whole number from 1 to 50");
          const { c, domainName } = yield* target;
          const answer = yield* c.rpc(
            "alidns",
            "AddDomainRecord",
            {
              DomainName: domainName,
              RR: rr,
              Type: type,
              Value: value,
              TTL: ttl,
              Line: line,
              Priority: type === "MX" ? priority : undefined,
            },
            z.object({ RecordId: z.string() }),
          );
          return { recordId: answer.RecordId };
        }).pipe(Effect.withSpan(`${TAG}(${label})`));
    });
  }),
);
