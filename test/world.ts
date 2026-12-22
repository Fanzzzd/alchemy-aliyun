import * as Alchemy from "alchemy";
import * as Alchemist from "alchemy/Alchemist";
import type { ProviderServices, StackServices } from "alchemy/Stack";
import { Effect, Layer, Redacted } from "effect";
import type { Scope } from "effect/Scope";
import { vi } from "vitest";
import * as Aliyun from "../src/index.ts";
import type { RamPolicyStatement } from "../src/RAM/index.ts";
import { mockAlibabaCloud } from "./mockAlibabaCloud.ts";
import { otherCloud } from "./otherCloud.ts";

/** What the program of a stack may need. The same type a user's program has to fit. */
type Resources<A> = Effect.Effect<A, never, StackServices | ProviderServices>;
type Cloud = Awaited<ReturnType<typeof mockAlibabaCloud>>;
export const execute = <A, E>(effect: Effect.Effect<A, E, Alchemist.Services | Scope>) =>
  Effect.runPromise(effect.pipe(Effect.scoped, Effect.provide(Alchemist.layer())));

/** Every binding, as deployed code provides them. */
const bindings = Layer.mergeAll(Aliyun.OSS.bindings, Aliyun.FC.bindings);
type Bindings = Layer.Success<typeof bindings>;

function worldOf(cloud: Cloud) {
  const state = Alchemy.inMemoryState();
  const providers = () =>
    Layer.mergeAll(Aliyun.providers(cloud.credentials), otherCloud).pipe(
      // As many tries as in production, without the wait.
      Layer.provide(Layer.succeed(Aliyun.PropagationRetry, { interval: 1, times: 6 })),
    );
  const stackOf = <A>(resources: Resources<A>) =>
    Alchemy.Stack("World", { providers: providers(), state }, resources);
  const apply = async <A>(operation: "deploy" | "destroy", resources: Resources<A>) => {
    const plan = await execute(
      Effect.gen(function* () {
        const plan = yield* Alchemist.plan({ stack: stackOf(resources), stage: "test", operation });
        const outputs = yield* Alchemist.apply(plan);
        return { outputs: outputs as unknown, summary: plan.summary, resources: plan.resources };
      }),
    );
    return plan;
  };
  /** Run code with exactly the environment given, as a separate process would have it. */
  const runWith = async <A, E>(
    environment: Record<string, string>,
    program: Effect.Effect<A, E, Bindings>,
  ) => {
    for (const name of Object.keys(process.env))
      if (/^(ALIBABA_CLOUD|ALCHEMY_ALIYUN|FC)_/.test(name)) vi.stubEnv(name, undefined);
    for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
    try {
      return await Effect.runPromise(program.pipe(Effect.provide(bindings)));
    } finally {
      vi.unstubAllEnvs();
    }
  };
  return {
    cloud,
    state,
    deploy: <A>(resources: Resources<A>) => apply("deploy", resources),
    destroy: <A>(resources: Resources<A>) => apply("destroy", resources),
    drift: <A>(resources: Resources<A>) =>
      execute(Alchemist.Drift.scan({ stack: stackOf(resources), stage: "test" })),
    runWith,
    /** What a script outside the cloud runs with: the account's own key. */
    accountEnvironment: {
      ALIBABA_CLOUD_ACCESS_KEY_ID: cloud.credentials.accessKeyId,
      ALIBABA_CLOUD_ACCESS_KEY_SECRET: Redacted.value(cloud.credentials.accessKeySecret),
      ALIBABA_CLOUD_ENDPOINT_OVERRIDE: cloud.credentials.endpointOverride,
      ALIBABA_CLOUD_ACCOUNT_ID: "123456",
    },
    /** Run code as a deployed function does: with the STS credentials of the function's role. */
    runIn: <A, E>(functionName: string, program: Effect.Effect<A, E, Bindings>) =>
      runWith(cloud.functionEnvironment(functionName), program),
    /** The statements of every policy on the role a function runs as. */
    grantsOf: (functionName: string): RamPolicyStatement[] => {
      const row = cloud.fc.get("/2023-03-30/functions/" + functionName);
      const role = cloud.ram.roles.get(cloud.ram.roleOf(String(row?.role)));
      return [...(role?.attached ?? [])].flatMap((key) => {
        const policy = cloud.ram.policies.get(key.replace("Custom:", ""));
        const current = policy?.versions.find((v) => v.IsDefaultVersion);
        return current ? JSON.parse(current.PolicyDocument).Statement : [];
      });
    },
  };
}
export type World = ReturnType<typeof worldOf>;
/** A test body with a mock account, its own state and a runtime. */
export const inCloud = (body: (world: World) => Promise<void>) => async () => {
  const cloud = await mockAlibabaCloud();
  try {
    await body(worldOf(cloud));
  } finally {
    cloud.close();
  }
};
export const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
/** The least a function needs to deploy. */
export const nodeFunction = {
  runtime: "nodejs22",
  handler: "index.handler",
  code: { zipFile: "UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==" },
} as const;
