import { Data, Effect, Schedule } from "effect";
type Failure = { message: string };
type Details = Failure & {
  status: number;
  code: string;
  requestId?: string;
  action: string;
  hostId?: string;
};
export class AliyunApiError extends Data.TaggedError("AliyunApiError")<Details> {}
export class AliyunNotFoundError extends Data.TaggedError("AliyunNotFoundError")<Details> {}
export class AliyunThrottledError extends Data.TaggedError("AliyunThrottledError")<Details> {}
export class AliyunConflictError extends Data.TaggedError("AliyunConflictError")<Details> {}
export class AliyunCredentialsError extends Data.TaggedError("AliyunCredentialsError")<Failure> {}
export class AliyunValidationError extends Data.TaggedError("AliyunValidationError")<Failure> {}
export class AliyunTimeoutError extends Data.TaggedError("AliyunTimeoutError")<Failure> {}
export const invalid = (message: string) => new AliyunValidationError({ message });
const transient = ({ status, code }: Details, idempotent = false) => {
  if (status === 0) return idempotent && code === "TransportError";
  if ([401, 403, 404, 409, 412].includes(status)) return false;
  if (status === 429 || /^Throttling\b/.test(code)) return true;
  return (
    idempotent &&
    status !== 400 &&
    ([500, 502, 503, 504].includes(status) || code === "ServiceUnavailable")
  );
};
export function apiError(d: Details) {
  if (d.status === 404 || d.code === "DomainRecordNotBelongToUser" || /\.NotFound$/i.test(d.code))
    return new AliyunNotFoundError(d);
  if ([409, 412].includes(d.status)) return new AliyunConflictError(d);
  if (d.status === 429 || d.code.startsWith("Throttling")) return new AliyunThrottledError(d);
  return new AliyunApiError(d);
}
export const retryTransient = <A, E, R>(effect: Effect.Effect<A, E, R>, idempotent = false) =>
  effect.pipe(
    Effect.retry({
      schedule: Schedule.exponential("200 millis").pipe(Schedule.jittered),
      times: 4,
      while: (e) =>
        (e instanceof AliyunApiError || e instanceof AliyunThrottledError) &&
        transient(e, idempotent),
    }),
  );
export const poll = <A, E, R>(
  action: string,
  read: Effect.Effect<A, E, R>,
  ready: (a: A) => boolean,
  minutes = 10,
) =>
  read.pipe(
    Effect.repeat({ until: ready, schedule: Schedule.spaced("3 seconds") }),
    Effect.timeoutOrElse({
      duration: `${minutes} minutes`,
      orElse: () => Effect.fail(new AliyunTimeoutError({ message: action + " timed out" })),
    }),
  );
