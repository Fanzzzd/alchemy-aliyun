import { Platform, type PlatformProps } from "alchemy/Platform";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import { createHostRuntimeContext } from "alchemy/Runtime/Process";
import { envStrings, type BaseRuntimeContext } from "alchemy/RuntimeContext";
import { Effect, Layer } from "effect";

/**
 * Two hosts of another cloud provider. Neither runs as a RAM role. `Worker`
 * has a runtime context, as a Cloudflare Worker does. `Server` only takes
 * environment variables from its bindings.
 */
interface Props extends PlatformProps {
  env?: Record<string, unknown>;
}
interface Attributes {
  /** What a process on the host sees. */
  env: Record<string, string>;
}
export type Worker = Resource<"Other.Worker", Props, Attributes, Props, never>;
export const Worker: Platform<Worker, never, object, BaseRuntimeContext> = Platform<Worker>(
  "Other.Worker",
  { createRuntimeContext: createHostRuntimeContext("Other.Worker") },
);
export type Server = Resource<"Other.Server", Props, Attributes, Props>;
export const Server = Resource<Server>("Other.Server");

/** The environment of each deployed host, by logical ID. */
export const otherHosts = new Map<string, Record<string, string>>();
const reconcile = (id: string, news: Props, bindings: readonly { data: Props }[]) =>
  Effect.sync(() => {
    const env = envStrings(Object.assign({}, ...bindings.map((b) => b.data.env), news.env));
    otherHosts.set(id, env);
    return { env };
  });
const remove = (id: string) => Effect.sync(() => void otherHosts.delete(id));
export const otherCloud = Layer.mergeAll(
  Provider.effect(
    Worker,
    Effect.succeed({
      reconcile: ({ id, news, bindings }) => reconcile(id, news, bindings),
      delete: ({ id }) => remove(id),
    }),
  ),
  Provider.effect(
    Server,
    Effect.succeed({
      reconcile: ({ id, news, bindings }) => reconcile(id, news, bindings),
      delete: ({ id }) => remove(id),
    }),
  ),
);
