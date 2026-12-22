import { createHash, randomUUID } from "node:crypto";
import { Effect } from "effect";
import * as Http from "effect/http/HttpClient";
import * as Request from "effect/http/HttpClientRequest";
import { z } from "zod";
import type { Credentials } from "../AuthProvider.js";
import { apiError, AliyunTimeoutError, invalid, retryTransient } from "../Errors.js";
import { endpointHost } from "../Region.js";
import { queryOf, type Params } from "./common.js";
import { signAcs3Request } from "./acs3.js";
import { signOss4Request } from "./oss4.js";
import { decode, parseXml, listObjects, deleted, deleteObjects } from "./xml.js";

const version = {
  sts: "2015-04-01",
  rds: "2014-08-15",
  vpc: "2016-04-28",
  ecs: "2014-05-26",
  alidns: "2015-01-09",
  fc: "2023-03-30",
};
type Method = "GET" | "HEAD" | "POST" | "PUT" | "DELETE";
type Service = keyof typeof version;
const errorSchema = z.object({
  Code: z.string().optional(),
  code: z.string().optional(),
  RequestId: z.string().optional(),
  HostId: z.string().optional(),
});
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
  const code = d?.Code ?? d?.code ?? "HttpError";
  // Error messages may echo request parameters, including passwords.
  return apiError({
    status,
    code,
    action,
    message: `${action} failed (${status}, ${code})`,
    requestId: d?.RequestId ?? requestId,
    hostId: d?.HostId,
  });
}
export function makeClient(http: Http.HttpClient, c: Credentials, region: string) {
  const send = (
    action: string,
    method: Method,
    sign: () => { url: string; headers: Record<string, string> },
    body?: string,
    retry = true,
    idempotent = method !== "POST",
  ) =>
    Effect.gen(function* () {
      const { url, headers } = sign();
      const req = Request.make(method)(url, { headers });
      const response = yield* http.execute(
        body === undefined ? req : Request.bodyText(req, body, headers["content-type"]),
      );
      const text = yield* response.text;
      if (response.status < 200 || response.status >= 300)
        return yield* failure(
          action,
          response.status,
          text,
          response.headers["x-acs-request-id"] ?? response.headers["x-oss-request-id"],
        );
      return { text, etag: response.headers.etag };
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
        duration: "60 seconds",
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
    const { host, method, path, query, form, json } = options;
    const body = form ? queryOf(form) : JSON.stringify(json);
    const headers =
      body === undefined
        ? undefined
        : {
            "content-type": form ? "application/x-www-form-urlencoded" : "application/json",
          };
    return send(
      action,
      method,
      () => {
        const signed = signAcs3Request({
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
            signed.path +
            (signed.query ? "?" + signed.query : ""),
          headers: signed.headers,
        };
      },
      body,
      true,
      // RPC uses POST for both reads and writes. Only reads and tokenized
      // writes are safe to repeat after an ambiguous transport or 5xx error.
      method !== "POST" ||
        (form !== undefined && /^(Describe|Get|List)/.test(action)) ||
        Boolean(form?.ClientToken || query?.ClientToken),
    ).pipe(Effect.flatMap((res) => decode(schema, res.text)));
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
    const oss = Effect.fn(function* (
      bucket: string,
      method: Method,
      query: Params = {},
      options: {
        key?: string;
        body?: string;
        headers?: Record<string, string>;
        retry?: boolean;
      } = {},
    ) {
      const { key, body } = options;
      if (
        !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) ||
        key?.split("/").some((k) => k === "." || k === "..")
      )
        return yield* invalid("Invalid OSS bucket or key");
      const headers = { ...options.headers };
      if (body !== undefined) {
        headers["content-type"] = key ? "application/octet-stream" : "application/xml";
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
        options.retry,
      );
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
    return { region, accountId, rpc, fc, oss, list, remove };
  });
}
export type Client = Effect.Success<ReturnType<typeof makeClient>>;
