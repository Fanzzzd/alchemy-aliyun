import { createHash, randomUUID } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { Effect } from "effect";
import * as Http from "effect/http/HttpClient";
import * as Request from "effect/http/HttpClientRequest";
import { z } from "zod";
import type { Credentials } from "../AuthProvider.js";
import { AliyunTimeoutError, apiError, checked, invalid, retryTransient } from "../Errors.js";
import { endpointHost } from "../Region.js";
import { queryOf, type Params } from "./common.js";
import { signAcs3Request } from "./acs3.js";
import { signMnsRequest } from "./mns.js";
import { signSlsRequest } from "./sls.js";
import { presignOss4Url, signOss4Request, type PresignOss4Request } from "./oss4.js";
import { PropagationRetry } from "../Propagation.js";
import { decode, parseXml, listObjects, deleted, deleteObjects } from "./xml.js";

const version = {
  sts: "2015-04-01",
  rds: "2014-08-15",
  kvstore: "2015-01-01",
  vpc: "2016-04-28",
  ecs: "2014-05-26",
  alidns: "2015-01-09",
  fc: "2023-03-30",
  ram: "2015-05-01",
  kms: "2016-01-20",
  cas: "2020-04-07",
  cr: "2018-12-01",
};
type Method = "GET" | "HEAD" | "POST" | "PUT" | "DELETE";
type Service = keyof typeof version;
const errorSchema = z.object({
  Code: z.string().optional(),
  code: z.string().optional(),
  errorCode: z.string().optional(),
  Message: z.string().optional(),
  message: z.string().optional(),
  RequestId: z.string().optional(),
  HostId: z.string().optional(),
  AccessDeniedDetail: z
    .object({ AuthAction: z.string().optional(), PolicyType: z.string().optional() })
    .nullish()
    .catch(undefined),
});
/**
 * Tell a refusal of the caller from a role the service cannot assume. RAM says
 * so in `AccessDeniedDetail`, but not every service passes that on, so the
 * message decides when it is missing.
 */
function reasonOf(d: z.infer<typeof errorSchema> | undefined) {
  const detail = d?.AccessDeniedDetail;
  if (detail?.PolicyType || detail?.AuthAction)
    return detail.PolicyType === "AssumeRolePolicy" || detail.AuthAction === "sts:AssumeRole"
      ? "RoleNotAssumable"
      : "CallerDenied";
  const message = d?.Message ?? d?.message ?? "";
  if (/PassRole/i.test(message)) return "CallerDenied";
  if (/\bassum\w*\W.*\brole\b|\brole\b.*\b(assum|not exist|not found)/i.test(message))
    return "RoleNotAssumable";
  if (/not authorized to (perform|do)/i.test(message)) return "CallerDenied";
}
const bodiless = (error: string | undefined) =>
  // OSS answers a failed HEAD with the XML error, base64 encoded, in a header.
  error ? Buffer.from(error, "base64").toString("utf8") : "";
function failure(action: string, status: number, text: string, requestId?: string) {
  let d;
  try {
    d = errorSchema.parse(
      text.trimStart().startsWith("<")
        ? z.object({ Error: errorSchema }).parse(parseXml(text)).Error
        : JSON.parse(text),
    );
  } catch {
    /* Gateways can return non-API errors. */
  }
  const code = d?.Code ?? d?.code ?? d?.errorCode ?? "HttpError";
  const reason = reasonOf(d);
  // Error messages may echo request parameters, including passwords.
  return apiError({
    status,
    code,
    action,
    message: `${action} failed (${status}, ${code})`,
    requestId: d?.RequestId ?? requestId,
    hostId: d?.HostId,
    ...(reason ? { reason } : {}),
  });
}
/**
 * Log Service may compress an answer and say so only in a header of its own, which
 * `fetch` does not know. JSON never starts with the first bytes of a gzip file.
 */
const inflated = (bytes: Uint8Array) =>
  bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes;
/** The ID that support asks for. Every service puts it in a header of its own. */
const requestIdOf = (headers: Readonly<Record<string, string | undefined>>) =>
  headers["x-acs-request-id"] ??
  headers["x-oss-request-id"] ??
  headers["x-mns-request-id"] ??
  headers["x-log-requestid"];
/**
 * Container Registry answers a refusal with status 200 and `IsSuccess: false`. Find the
 * status that other services give its code. A code that does not say plainly that nothing
 * changed keeps the 200, which leaves that open.
 */
const refusalSchema = z.object({ IsSuccess: z.literal(false), Code: z.string().default("") });
const refusedByRegistry = (text: string) => {
  let code: string;
  try {
    code = refusalSchema.parse(JSON.parse(text)).Code;
  } catch {
    return;
  }
  return code.endsWith("_NOT_EXIST") ? 404 : code.endsWith("_EXIST") ? 409 : 200;
};
/** Read an answer. The operation went through, so one that makes no sense is no refusal. */
const answer = <T>(
  action: string,
  schema: z.ZodType<T>,
  res: { status: number; headers: Readonly<Record<string, string | undefined>>; text: string },
  xml = false,
) =>
  decode(schema, res.text, xml).pipe(
    Effect.mapError(({ message }) =>
      apiError({
        action,
        status: res.status,
        code: "MalformedResponse",
        message: `${action}: ${message}`,
        requestId: requestIdOf(res.headers),
      }),
    ),
  );
export function makeClient(http: Http.HttpClient, c: Credentials, region: string) {
  const send = (
    action: string,
    method: Method,
    sign: () => { url: string; headers: Record<string, string> },
    body?: string | Uint8Array,
    {
      retry = true,
      idempotent = method !== "POST",
      seconds = 60,
      hasResult = () => false,
      refusal = () => undefined,
    }: {
      retry?: boolean;
      idempotent?: boolean;
      seconds?: number;
      /** Whether an answer that reports a failure still has a result to read. */
      hasResult?: (text: string) => boolean;
      /** The status of a refusal that an answer with a status of success holds. */
      refusal?: (text: string) => number | undefined;
    } = {},
  ) =>
    Effect.gen(function* () {
      const { url, headers } = sign();
      const req = Request.make(method)(url, { headers });
      const response = yield* http.execute(
        body === undefined
          ? req
          : typeof body === "string"
            ? Request.bodyText(req, body, headers["content-type"])
            : Request.bodyUint8Array(req, body, headers["content-type"]),
      );
      const bytes = new Uint8Array(yield* response.arrayBuffer);
      const text = () => new TextDecoder().decode(bytes);
      const failed = response.status < 200 || response.status >= 300;
      const status = failed && !hasResult(text()) ? response.status : refusal(text());
      if (status !== undefined)
        return yield* failure(
          action,
          status,
          text() || bodiless(response.headers["x-oss-err"]),
          requestIdOf(response.headers),
        );
      return {
        status: response.status,
        headers: response.headers as Readonly<Record<string, string | undefined>>,
        etag: response.headers.etag,
        bytes,
        get text() {
          return text();
        },
      };
    }).pipe(
      Effect.catchTag("HttpClientError", () =>
        Effect.fail(
          apiError({
            action,
            status: 0,
            message: action + " transport failed",
            code: "TransportError",
          }),
        ),
      ),
      Effect.timeoutOrElse({
        duration: `${seconds} seconds`,
        orElse: () => Effect.fail(new AliyunTimeoutError({ message: action + " timed out" })),
      }),
      (effect) => (retry ? retryTransient(effect, idempotent) : effect),
    );
  function acs<T>(
    service: Service,
    action: string,
    schema: z.ZodType<T>,
    options: {
      host: string;
      method: Method;
      path?: string;
      query?: Params;
      form?: Params;
      json?: unknown;
    },
  ) {
    return signed(service, action, options).pipe(
      Effect.flatMap((res) => answer(action, schema, res)),
    );
  }
  function signed(
    service: Service,
    action: string,
    options: {
      host: string;
      method: Method;
      path?: string;
      query?: Params;
      form?: Params;
      json?: unknown;
      raw?: { body: Uint8Array; headers: Record<string, string>; seconds: number };
    },
  ) {
    const { host, method, path, query, form, json, raw } = options;
    const body = raw?.body ?? (form ? queryOf(form) : JSON.stringify(json));
    const headers = raw
      ? raw.headers
      : body === undefined
        ? undefined
        : {
            "content-type": form ? "application/x-www-form-urlencoded" : "application/json",
          };
    return send(
      action,
      method,
      () => {
        const request = signAcs3Request({
          ...c,
          host,
          method,
          path,
          query,
          headers,
          action,
          version: version[service],
          body,
          date: new Date(),
          nonce: randomUUID(),
        });
        return {
          url:
            (c.endpointOverride?.replace(/\/$/, "") ?? "https://" + host) +
            request.path +
            (request.query ? "?" + request.query : ""),
          headers: request.headers,
        };
      },
      body,
      {
        // RPC uses POST for both reads and writes. Only reads, cryptography and tokenized
        // writes are safe to repeat after an ambiguous transport or 5xx error.
        idempotent:
          method !== "POST" ||
          (form !== undefined &&
            /^(?:Describe|Get|List)|^(?:Encrypt|Decrypt|GenerateDataKey)$/.test(action)) ||
          Boolean(form?.ClientToken || query?.ClientToken) ||
          // KVStore calls the token of a new instance by another name.
          (service === "kvstore" && action === "CreateInstance" && Boolean(form?.Token)),
        seconds: raw?.seconds,
        refusal: service === "cr" ? refusedByRegistry : undefined,
      },
    );
  }
  function rpc<T = unknown>(
    service: Exclude<Service, "fc">,
    action: string,
    params: Params,
    schema: z.ZodType<T>,
  ) {
    return acs(service, action, schema, {
      host: endpointHost[service](region),
      method: "POST",
      form: params,
      query: { Format: "JSON" },
    });
  }
  const identity = c.accountId
    ? Effect.succeed(c.accountId)
    : rpc("sts", "GetCallerIdentity", {}, z.object({ AccountId: z.string().regex(/^\d+$/) })).pipe(
        Effect.map((x) => x.AccountId),
      );
  return Effect.gen(function* () {
    const accountId = yield* Effect.cached(identity);
    function fc<T = unknown>(
      action: string,
      method: Method,
      path: string,
      json: unknown,
      schema: z.ZodType<T>,
      query?: Params,
    ) {
      return accountId.pipe(
        Effect.flatMap((id) =>
          acs("fc", action, schema, {
            method,
            path: "/" + version.fc + path,
            host: endpointHost.fc(id, region),
            json,
            query,
          }),
        ),
      );
    }
    /** Call an FC operation whose request and response bodies are raw bytes. */
    const fcRaw = (
      action: string,
      path: string,
      raw: { body: Uint8Array; headers: Record<string, string>; seconds: number },
    ) =>
      accountId.pipe(
        Effect.flatMap((id) =>
          signed("fc", action, {
            method: "POST",
            path: "/" + version.fc + path,
            host: endpointHost.fc(id, region),
            raw,
          }),
        ),
      );
    /**
     * Where a signed request goes. A local stand-in for Alibaba Cloud serves every host,
     * and some of them have the account or project in their name, so a header tells it which
     * one is meant.
     */
    const routed = (
      host: string,
      signed: { path: string; query: string; headers: Record<string, string> },
    ) => ({
      url:
        (c.endpointOverride?.replace(/\/$/, "") ?? "https://" + host) +
        signed.path +
        (signed.query ? "?" + signed.query : ""),
      headers: c.endpointOverride
        ? { ...signed.headers, "x-forwarded-host": host }
        : signed.headers,
    });
    /**
     * Call Message Service, whose requests and answers are XML. `resultRoot` names the root
     * of an answer that reports a failure of some messages next to the success of others.
     * `repeatable: false` marks a GET that changes something: receiving a message hides it.
     */
    const mns = <T = unknown>(
      action: string,
      method: "GET" | "PUT" | "POST" | "DELETE",
      path: string,
      schema: z.ZodType<T>,
      options: {
        query?: Params;
        body?: string;
        internal?: boolean;
        resultRoot?: string;
        repeatable?: boolean;
      } = {},
    ) =>
      Effect.gen(function* () {
        const { query, body, internal, resultRoot, repeatable = method !== "POST" } = options;
        const request = {
          ...c,
          host: endpointHost.mns(yield* accountId, region, internal),
          method,
          path,
          query,
          body,
          headers: body === undefined ? undefined : { "content-type": "text/xml" },
        };
        // The date changes with every attempt, but the query is right or wrong once.
        yield* checked(() => signMnsRequest({ ...request, date: new Date() }));
        const res = yield* send(
          action,
          method,
          () => routed(request.host, signMnsRequest({ ...request, date: new Date() })),
          body,
          {
            idempotent: repeatable,
            hasResult: (text) => resultRoot !== undefined && text.includes(`<${resultRoot}`),
          },
        );
        return yield* answer(action, schema, res, true);
      });
    /**
     * Call Simple Log Service. Without a `project` the request goes to the host of the
     * region, which creates projects. `repeatable` marks a POST that changes nothing.
     */
    const sls = <T = unknown>(
      action: string,
      method: "GET" | "PUT" | "POST" | "DELETE",
      path: string,
      schema: z.ZodType<T>,
      options: {
        project?: string;
        query?: Params;
        json?: unknown;
        raw?: { body: Uint8Array; rawSize: number; headers: Record<string, string> };
        repeatable?: boolean;
      } = {},
    ) => {
      const { project, query, json, raw, repeatable = method !== "POST" } = options;
      const host = endpointHost.sls(region, project);
      const body = raw?.body ?? (json === undefined ? undefined : JSON.stringify(json));
      const headers =
        raw?.headers ?? (body === undefined ? undefined : { "content-type": "application/json" });
      return send(
        action,
        method,
        () =>
          routed(
            host,
            signSlsRequest({
              ...c,
              host,
              method,
              path,
              query,
              headers,
              body,
              rawSize: raw?.rawSize,
              date: new Date(),
            }),
          ),
        body,
        { idempotent: repeatable },
      ).pipe(
        Effect.flatMap(({ status, headers, bytes }) =>
          checked(() => new TextDecoder().decode(inflated(bytes))).pipe(
            Effect.orElseSucceed(() => "unreadable"),
            Effect.flatMap((text) => answer(action, schema, { status, headers, text })),
          ),
        ),
      );
    };
    const target = (bucket: string, key?: string) =>
      /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) &&
      !key?.split("/").some((k) => k === "." || k === "..");
    const oss = Effect.fn(function* (
      bucket: string,
      method: Method,
      query: Params = {},
      options: {
        key?: string;
        body?: string | Uint8Array;
        contentType?: string;
        headers?: Record<string, string>;
        retry?: boolean;
      } = {},
    ) {
      const { key, body } = options;
      if (!target(bucket, key)) return yield* invalid("Invalid OSS bucket or key");
      const headers = { ...options.headers };
      if (body !== undefined) {
        headers["content-type"] =
          options.contentType ?? (key ? "application/octet-stream" : "application/xml");
        headers["content-md5"] = createHash("md5").update(body).digest("base64");
      }
      return yield* send(
        "OSS " + method,
        method,
        () =>
          signOss4Request({
            ...c,
            bucket,
            key,
            method,
            region,
            query,
            body,
            headers,
            date: new Date(),
          }),
        body,
        { retry: options.retry },
      );
    });
    /** Sign a URL for one object. It sends no request. */
    const presign = Effect.fn(function* (
      request: Omit<PresignOss4Request, keyof Credentials | "region">,
    ) {
      if (!request.key || !target(request.bucket, request.key))
        return yield* invalid("Invalid OSS bucket or key");
      return yield* checked(() => presignOss4Url({ ...c, ...request, region }));
    });
    const list = Effect.fn(function* (bucket: string, prefix: string) {
      const keys: string[] = [];
      let token: string | undefined;
      do {
        const page = yield* oss(bucket, "GET", {
          "list-type": 2,
          prefix,
          "continuation-token": token,
        }).pipe(Effect.flatMap((r) => decode(listObjects, r.text, true)));
        const result = page.ListBucketResult;
        keys.push(...result.Contents.map((o) => o.Key));
        if (result.IsTruncated === "false") break;
        if (!result.NextContinuationToken || token === result.NextContinuationToken)
          return yield* invalid("Missing OSS continuation token");
        token = result.NextContinuationToken;
      } while (token);
      return keys;
    });
    const remove = Effect.fn(function* (bucket: string, keys: readonly string[]) {
      for (let i = 0; i < keys.length; i += 1000) {
        const batch = keys.slice(i, i + 1000);
        const result = yield* oss(
          bucket,
          "POST",
          { delete: "" },
          { body: deleteObjects(batch) },
        ).pipe(Effect.flatMap((r) => decode(deleted, r.text, true)));
        const removed = new Set(result.DeleteResult.Deleted.map((d) => d.Key));
        if (batch.some((k) => !removed.has(k))) return yield* invalid("Incomplete OSS deletion");
      }
    });
    const propagation = yield* PropagationRetry;
    return {
      region,
      accountId,
      propagation,
      rpc,
      fc,
      fcRaw,
      mns,
      sls,
      oss,
      presign,
      list,
      remove,
    };
  });
}
export type Client = Effect.Success<ReturnType<typeof makeClient>>;
