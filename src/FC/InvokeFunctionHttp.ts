import type { Input } from "alchemy/Input";
import { Effect, Layer } from "effect";
import * as AliyunBindings from "../AliyunBindings.js";
import { fcArn } from "../Arn.js";
import { attribute, labelOf } from "../BindingSupport.js";
import { invalid, type AliyunError } from "../Errors.js";
import {
  InvokeFunction,
  type FunctionRef,
  type FunctionTarget,
  type InvokeFunctionRequest,
  type InvokeFunctionResult,
} from "./InvokeFunction.js";

const TAG = "Aliyun.FC.InvokeFunction";
const arnOf = (fn: FunctionTarget): Input<string> =>
  fn.arn ?? fcArn("*", "*", "functions/" + String(fn.functionName));
export const InvokeFunctionHttp = Layer.effect(
  InvokeFunction,
  Effect.gen(function* () {
    const bind = yield* AliyunBindings.Bind;
    return Effect.fn(function* (fn: FunctionTarget) {
      const label = labelOf<FunctionRef>(fn, (ref) => ref.arn ?? ref.functionName);
      const functionName = yield* attribute<string>(fn.functionName);
      const functionRegion = yield* attribute<string | undefined>(fn.region);
      const resolve = yield* AliyunBindings.makeClientResolver;
      if (!globalThis.__ALCHEMY_RUNTIME__)
        yield* bind`${TAG}(${label})`({
          policyStatements: [
            { Effect: "Allow", Action: ["fc:InvokeFunction"], Resource: [arnOf(fn)] },
          ],
        });
      return (
        request: InvokeFunctionRequest = {},
      ): Effect.Effect<InvokeFunctionResult, AliyunError> =>
        Effect.gen(function* () {
          const { payload = "", invocationType = "Sync", timeoutSeconds = 600 } = request;
          if (!(timeoutSeconds > 0)) return yield* invalid("timeoutSeconds must be positive");
          const name = yield* functionName;
          if (!/^[a-zA-Z_][\w-]{0,127}$/.test(name)) return yield* invalid("Invalid function name");
          const c = yield* resolve(yield* functionRegion);
          const r = yield* c.fcRaw("InvokeFunction", `/functions/${name}/invocations`, {
            body: typeof payload === "string" ? new TextEncoder().encode(payload) : payload,
            headers: {
              "content-type": request.contentType ?? "application/octet-stream",
              "x-fc-invocation-type": invocationType,
            },
            seconds: timeoutSeconds,
          });
          const requestId = r.headers["x-fc-request-id"];
          const errorType = r.headers["x-fc-error-type"];
          return {
            status: r.status,
            body: r.bytes,
            ...(requestId ? { requestId } : {}),
            ...(errorType ? { errorType } : {}),
          };
        }).pipe(Effect.withSpan(`${TAG}(${label})`));
    });
  }),
);
