import { Resource } from "alchemy/Resource";
import { Unowned } from "alchemy/AdoptPolicy";
import { Effect } from "effect";
import { z } from "zod";
import { physical, provider, optional, replacement } from "../Lifecycle.js";
import type { Client } from "../Protocol/client.js";
import { invalid } from "../Errors.js";

export type TriggerProps = {
  functionName: string;
  region?: string;
  triggerName?: string;
  qualifier?: string;
} & (
  | {
      triggerType: "http";
      authType: "anonymous" | "function" | "jwt";
      methods: string[];
      disableURLInternet?: boolean;
      jwtConfig?: Record<string, unknown>;
    }
  | {
      triggerType: "timer";
      cronExpression: string;
      payload?: string;
      enable?: boolean;
    }
);
const schema = z.object({
  triggerName: z.string(),
  triggerId: z.string(),
  triggerType: z.enum(["http", "timer"]),
  qualifier: z.string().nullish(),
  triggerConfig: z.string(),
  httpTrigger: z
    .object({
      urlInternet: z.string().nullish(),
      urlIntranet: z.string().nullish(),
    })
    .nullish(),
});
type Attributes = Omit<z.infer<typeof schema>, "httpTrigger"> & {
  functionName: string;
  region: string;
  urlInternet?: string;
  urlIntranet?: string;
};
/**
 * An HTTP address or a schedule that invokes a function. For the events of a bucket, use
 * `OSS.BucketEventSource`.
 */
export type Trigger = Resource<"Aliyun.FC.Trigger", TriggerProps, Attributes>;
export const Trigger = Resource<Trigger>("Aliyun.FC.Trigger");
const path = (fn: string) => "/functions/" + fn + "/triggers";
const configSchema = z.looseObject({ authConfig: z.string().nullish() });
function normalizeTriggerConfig(text: string) {
  const { authConfig, ...rest } = configSchema.parse(JSON.parse(text));
  if (!authConfig) return JSON.stringify(rest);
  const jwtConfig = z.record(z.string(), z.unknown()).parse(JSON.parse(authConfig));
  return JSON.stringify({ ...rest, jwtConfig });
}
const get = Effect.fn(function* (c: Client, functionName: string, name: string) {
  const result = yield* optional(
    c.fc("GetTrigger", "GET", path(functionName) + "/" + name, undefined, schema),
  );
  if (result) {
    const { httpTrigger, ...rest } = result;
    return {
      ...rest,
      urlInternet: httpTrigger?.urlInternet ?? undefined,
      urlIntranet: httpTrigger?.urlIntranet ?? undefined,
      triggerConfig:
        result.triggerType === "http"
          ? yield* Effect.try({
              try: () => normalizeTriggerConfig(result.triggerConfig),
              catch: () => invalid("Malformed HTTP trigger configuration"),
            })
          : result.triggerConfig,
      functionName,
      region: c.region,
      qualifier: result.qualifier ?? "LATEST",
    };
  }
});
export const triggerProvider = provider(Trigger, (client) => ({
  stables: ["functionName", "triggerName", "triggerType", "triggerId", "region"],
  diff: ({ olds, news, output }) =>
    replacement<TriggerProps>({ client, olds, news, output }, [
      "functionName",
      "triggerType",
      "triggerName",
    ]),
  read: ({ olds, output }) =>
    Effect.gen(function* () {
      const name = output?.triggerName ?? olds.triggerName;
      const fn = output?.functionName ?? olds.functionName;
      if (!name || !fn) return;
      const result = yield* get(yield* client(output?.region ?? olds.region), fn, name);
      if (!output && result && result.triggerType !== olds.triggerType)
        return yield* invalid("Adopted FC trigger must match the requested triggerType");
      return result && !output ? Unowned(result) : result;
    }),
  reconcile: ({ news, output, id, instanceId }) =>
    Effect.gen(function* () {
      const {
        functionName,
        region,
        triggerName,
        triggerType,
        qualifier = "LATEST",
        ...config
      } = news;
      const c = yield* client(region),
        name = output?.triggerName ?? (yield* physical(id, instanceId, triggerName));
      const wireConfig = () => {
        if (!("jwtConfig" in config)) return config;
        const { jwtConfig, ...fields } = config;
        return { ...fields, authConfig: JSON.stringify(jwtConfig) };
      };
      const payload = {
        qualifier,
        triggerConfig: JSON.stringify(wireConfig()),
      };
      if (output)
        yield* c.fc("UpdateTrigger", "PUT", path(functionName) + "/" + name, payload, z.unknown());
      else
        yield* c.fc(
          "CreateTrigger",
          "POST",
          path(functionName),
          { ...payload, triggerName: name, triggerType },
          z.unknown(),
        );
      return (
        (yield* get(c, functionName, name)) ?? (yield* invalid("Missing FC trigger after write"))
      );
    }),
  delete: ({ output: o }) =>
    client(o.region).pipe(
      Effect.flatMap((c) =>
        optional(
          c.fc(
            "DeleteTrigger",
            "DELETE",
            path(o.functionName) + "/" + o.triggerName,
            undefined,
            z.unknown(),
          ),
        ),
      ),
      Effect.asVoid,
    ),
}));
