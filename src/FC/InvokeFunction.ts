import * as Binding from "alchemy/Binding";
import type { Effect } from "effect";
import type { AliyunError } from "../Errors.js";
import type { Function } from "./Function.js";

/** A function outside the stack, or one a running function knows by name. */
export interface FunctionRef {
  functionName: string;
  /** @default the ambient region */
  region?: string;
  /** Its ACS resource name. Without it a grant covers this name in any region and account. */
  arn?: string;
}
export type FunctionTarget = Function | FunctionRef;
export interface InvokeFunctionRequest {
  /** The event, sent as is. */
  payload?: string | Uint8Array;
  /** @default "application/octet-stream" */
  contentType?: string;
  /** `Async` queues the event and answers at once with an empty body. @default "Sync" */
  invocationType?: "Sync" | "Async";
  /** Give up after this many seconds. @default 600 */
  timeoutSeconds?: number;
}
export interface InvokeFunctionResult {
  /** 200 for a synchronous call and 202 for a queued one. */
  status: number;
  /** What the function returned. */
  body: Uint8Array;
  requestId?: string;
  /** Set when the function itself failed. The body then describes the error. */
  errorType?: string;
}
/**
 * Call another function. It grants `fc:InvokeFunction` on that function alone.
 *
 * ```ts
 * const invoke = yield* Aliyun.FC.InvokeFunction(resizer);
 * const { body } = yield* invoke({ payload: JSON.stringify({ key: "a.png" }) });
 * ```
 *
 * A function that throws does not fail the call. Check `errorType`.
 */
export interface InvokeFunction extends Binding.Service<
  InvokeFunction,
  "Aliyun.FC.InvokeFunction",
  (
    fn: FunctionTarget,
  ) => Effect.Effect<
    (request?: InvokeFunctionRequest) => Effect.Effect<InvokeFunctionResult, AliyunError>
  >
> {}
export const InvokeFunction = Binding.Service<InvokeFunction>("Aliyun.FC.InvokeFunction");
