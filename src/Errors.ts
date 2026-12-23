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
  /**
   * No clear answer came to the request, or to an earlier attempt of it: the
   * connection broke, the server failed, or the answer is unreadable. If the
   * request changes something, it may have done so, although the last attempt
   * was refused.
   */
  uncertain?: true;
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
export class AliyunTimeoutError extends plain("AliyunTimeoutError") {
  /** Nobody knows what became of a request that was not waited for. */
  readonly uncertain = true;
}
/** Any failure of a call to Alibaba Cloud. Tell them apart by `_tag`. */
export type AliyunError =
  | AliyunApiError
  | AliyunNotFoundError
  | AliyunThrottledError
  | AliyunConflictError
  | AliyunCredentialsError
  | AliyunValidationError
  | AliyunTimeoutError;
const isAnswer = (error: unknown) =>
  error instanceof AliyunApiError ||
  error instanceof AliyunNotFoundError ||
  error instanceof AliyunThrottledError ||
  error instanceof AliyunConflictError;
/** Whether an answer with this status says no. A gateway may send a 408 after the request arrived. */
const refuses = (status: number) => status >= 400 && status < 500 && status !== 408;
/**
 * Whether Alibaba Cloud refused a request, so that nothing changed. A timeout,
 * a lost connection, a server error or an unreadable answer leaves that open,
 * and so does a refusal that follows one of them.
 */
export const isRejection = (error: unknown) =>
  error instanceof AliyunValidationError ||
  (isAnswer(error) && !error.uncertain && refuses(error.status));
export const invalid = (message: string) => new AliyunValidationError({ message });
/** Run a check that throws `AliyunValidationError` and fail with that error. */
export const checked = <A>(check: () => A) =>
  Effect.try({
    try: check,
    catch: (e) =>
      e instanceof AliyunValidationError ? e : invalid(e instanceof Error ? e.message : String(e)),
  });
/** Whether a request came too fast. Log Service and Message Service say so with a 403. */
const isThrottled = ({ status, code }: Details) =>
  status === 429 ||
  code.startsWith("Throttling") ||
  /^(?:QpsLimitExceeded|(?:Project|Shard)?(?:Read|Write)QuotaExceed)$/.test(code);
/** Whether Function Compute rejected a concurrent mutation before applying it. */
const isConcurrentUpdate = ({ status, code }: Details) =>
  status === 409 && code === "ConcurrentUpdateError";
const transient = (d: Details, idempotent = false) => {
  const { status, code } = d;
  // It may have taken effect, even if the server says that it came too fast.
  if (d.uncertain && !idempotent) return false;
  if (status === 0) return code === "TransportError";
  if (isThrottled(d) || isConcurrentUpdate(d)) return true;
  if ([401, 403, 404, 409, 412].includes(status)) return false;
  return (
    idempotent &&
    status !== 400 &&
    ([500, 502, 503, 504].includes(status) || code === "ServiceUnavailable")
  );
};
/** Codes for something that is not there, or already is, whatever their status. */
const NOT_FOUND =
    /(?:^|\.)No(?:tFound|Exist)$|^EntityNotExist\b|^(?:Project|LogStore|IndexConfig)NotExist$|_NOT_EXIST$|^DomainNotFound$|^(?:DomainRecordNotBelongTo|IncorrectDomain)User$/i,
  CONFLICT =
    /^(?:EntityAlreadyExists|DeleteConflict)\b|^(?:Project|LogStore|Index)AlreadyExists?$|(?<!_NOT)_EXIST$|^InvalidDomainName\.Duplicate$|^(?:Aliyun)?DomainAddedByOthers$|^DomainRecordDuplicate$/i;
export function apiError(details: Details) {
  const d: Details = refuses(details.status) ? details : { ...details, uncertain: true };
  if (isThrottled(d)) return new AliyunThrottledError(d);
  // An unknown access key or region also answers 404. It says nothing about the resource.
  if (/^InvalidAccessKeyId\b|^InvalidRegionId\b|\bRegionNotFound$/.test(d.code))
    return new AliyunApiError(d);
  if (d.status === 404 || NOT_FOUND.test(d.code)) return new AliyunNotFoundError(d);
  if ([409, 412].includes(d.status) || CONFLICT.test(d.code)) return new AliyunConflictError(d);
  return new AliyunApiError(d);
}
/**
 * Repeat a request while `again` says so. The last failure is the result. When an
 * attempt before it may have arrived, it says so in `uncertain`.
 */
export const retrying = <A, E, R>(
  request: Effect.Effect<A, E, R>,
  options: { schedule: Schedule.Schedule<unknown>; times: number; again: (error: E) => boolean },
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    let uncertain = false;
    return request.pipe(
      Effect.tapError((e) =>
        Effect.sync(() => {
          uncertain ||= (isAnswer(e) || e instanceof AliyunTimeoutError) && !isRejection(e);
        }),
      ),
      Effect.retry({ schedule: options.schedule, times: options.times, while: options.again }),
      Effect.mapError((e) => {
        if (!uncertain || !isRejection(e) || !isAnswer(e)) return e;
        const { status, code, action, requestId, hostId, reason } = e;
        const message = e.message + ". An earlier attempt got no clear answer";
        const details = { status, code, action, message, requestId, hostId, reason };
        // The same status and code make an error of the same class.
        return apiError({ ...details, uncertain }) as E;
      }),
    );
  });
export const retryTransient = <A, E, R>(effect: Effect.Effect<A, E, R>, idempotent = false) =>
  retrying(effect, {
    schedule: Schedule.exponential("200 millis").pipe(Schedule.jittered),
    times: 4,
    again: (e) =>
      (e instanceof AliyunApiError ||
        e instanceof AliyunThrottledError ||
        e instanceof AliyunConflictError) &&
      transient(e, idempotent),
  });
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
