import { Effect, Redacted } from "effect";
import type { HttpClient } from "effect/http/HttpClient";
import type { Credentials } from "../AuthProvider.js";
import { AliyunCredentialsError } from "../Errors.js";
import { makeClient } from "./client.js";

export const unavailable = () =>
  new AliyunCredentialsError({
    message: "Missing or invalid Aliyun credentials, region or endpoint",
  });
/** Build a client after checking what it is given. An endpoint override may only point at this machine. */
export const connect = (http: HttpClient, c: Credentials, region: string) =>
  !/^[a-z0-9-]+$/.test(region) ||
  !c.accessKeyId.trim() ||
  !Redacted.value(c.accessKeySecret).trim() ||
  (c.accountId && !/^\d+$/.test(c.accountId)) ||
  (c.endpointOverride &&
    !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/?$/.test(c.endpointOverride))
    ? Effect.fail(unavailable())
    : makeClient(http, c, region);
