import { type Cause, Data, Effect, Schedule } from "effect";
type Failure = { message: string };
type Details = Failure & {
  status: number;
  code: string;
  requestId?: string;
  action: string;
  hostId?: string;
  /**
   * Why access was refused, when the answer tells: the caller lacks a
   * permission, or Function Compute cannot assume the role it was given.
   */
  reason?: "CallerDenied" | "RoleNotAssumable";
};
/** The constructor of an error with this tag and these fields. */
type Tagged<Tag extends string, Fields> = new (
  fields: Fields,
) => Cause.YieldableError & { readonly _tag: Tag } & Readonly<Fields>;
const detailed = <Tag extends string>(tag: Tag): Tagged<Tag, Details> =>
  Data.TaggedError(tag)<Details>;
const plain = <Tag extends string>(tag: Tag): Tagged<Tag, Failure> =>
  Data.TaggedError(tag)<Failure>;
export class AliyunApiError extends detailed("AliyunApiError") {}
export class AliyunNotFoundError extends detailed("AliyunNotFoundError") {}
export class AliyunThrottledError extends detailed("AliyunThrottledError") {}
export class AliyunConflictError extends detailed("AliyunConflictError") {}
export class AliyunCredentialsError extends plain("AliyunCredentialsError") {}
export class AliyunValidationError extends plain("AliyunValidationError") {}
export class AliyunTimeoutError extends plain("AliyunTimeoutError") {}
/** Any failure of a call to Alibaba Cloud. Tell them apart by `_tag`. */
export type AliyunError =
  | AliyunApiError
  | AliyunNotFoundError
  | AliyunThrottledError
  | AliyunConflictError
  | AliyunCredentialsError
  | AliyunValidationError
  | AliyunTimeoutError;
/**
 * Whether Alibaba Cloud refused a request, so that nothing changed. A timeout,
 * a lost connection or a server error leaves that open.
 */
export const isRejection = (error: unknown) =>
  error instanceof AliyunValidationError ||
  ((error instanceof AliyunApiError ||
    error instanceof AliyunNotFoundError ||
    error instanceof AliyunThrottledError ||
    error instanceof AliyunConflictError) &&
    error.status >= 400 &&
    error.status < 500);
export const invalid = (message: string) => new AliyunValidationError({ message });
/** Run a check that throws `AliyunValidationError` and fail with that error. */
export const checked = <A>(check: () => A) =>
  Effect.try({
    try: check,
    catch: (e) =>
      e instanceof AliyunValidationError ? e : invalid(e instanceof Error ? e.message : String(e)),
  });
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
  if (
    d.status === 404 ||
    d.code === "DomainRecordNotBelongToUser" ||
    /\.NotFound$|^EntityNotExist\b/i.test(d.code)
  )
    return new AliyunNotFoundError(d);
  if ([409, 412].includes(d.status) || /^(EntityAlreadyExists|DeleteConflict)\b/.test(d.code))
    return new AliyunConflictError(d);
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
