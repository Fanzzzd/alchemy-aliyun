import { Context, type Duration, Effect, Schedule } from "effect";
import {
  AliyunNotFoundError,
  AliyunValidationError,
  invalid,
  retrying,
  type AliyunError,
} from "./Errors.js";

export interface PropagationPolicy {
  /** Wait before the first retry. Every later wait is twice as long. */
  readonly interval: Duration.Input;
  /** Retries after the first attempt. */
  readonly times: number;
}
/**
 * How long to wait for a change to RAM to reach every server. RAM accepts a new
 * role, user, group or policy before all of its servers, and the services that
 * assume the role, can see it. The default gives up after about 30 seconds.
 *
 * ```ts
 * Aliyun.providers().pipe(
 *   Layer.provide(Layer.succeed(Aliyun.PropagationRetry, { interval: "1 second", times: 7 })),
 * )
 * ```
 */
export const PropagationRetry: Context.Reference<PropagationPolicy> = Context.Reference(
  "Aliyun/PropagationRetry",
  { defaultValue: (): PropagationPolicy => ({ interval: "500 millis", times: 6 }) },
);

/** What a client carries of it. */
type Waiting = { readonly propagation: PropagationPolicy };
/**
 * Repeat a request while `pending` says that it failed only because an earlier
 * change has not arrived yet. Any other failure ends it at once, and the last
 * failure is the result when the retries run out.
 */
export const whilePropagating = <A, E, R>(
  { propagation: { interval, times } }: Waiting,
  request: Effect.Effect<A, E, R>,
  pending: (error: E) => boolean,
): Effect.Effect<A, E, R> =>
  retrying(request, { schedule: Schedule.exponential(interval), times, again: pending });

/** Whether RAM does not know a role, user, group or policy, as opposed to a link between two of them. */
export const isUnknownEntity = (error: unknown) =>
  error instanceof AliyunNotFoundError &&
  /^EntityNotExist(\.(Role|User|Group|Policy))?$/.test(error.code);

/** Read back what was just written, until a server that knows it answers. */
export const readBack = <A, R>(
  c: Waiting,
  what: string,
  read: Effect.Effect<A | undefined, AliyunError, R>,
  current: (value: A) => boolean = () => true,
): Effect.Effect<A, AliyunError, R> => {
  const stale = invalid(`${what} does not show what was just written`);
  return whilePropagating(
    c,
    Effect.flatMap(read, (value) =>
      value !== undefined && current(value)
        ? Effect.succeed(value)
        : Effect.fail<AliyunError>(stale),
    ),
    (error) => error instanceof AliyunValidationError && error === stale,
  );
};
