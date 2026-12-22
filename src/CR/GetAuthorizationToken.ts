import * as Binding from "alchemy/Binding";
import type { Effect, Redacted } from "effect";
import type { AliyunError } from "../Errors.js";
import type { InstanceTarget } from "./api.js";

export interface GetAuthorizationTokenRequest {
  /** 1 to 24. With temporary credentials the token ends with them at the latest. @default 1 */
  expiresInHours?: number;
}
export interface GetAuthorizationTokenResult {
  username: string;
  password: Redacted.Redacted<string>;
  expiresAt: Date;
}
/**
 * Get a temporary login for the registry of an Enterprise Edition instance. It grants
 * `cr:GetAuthorizationToken` on that instance alone.
 *
 * ```ts
 * const login = yield* Aliyun.CR.GetAuthorizationToken(repository);
 * const { username, password } = yield* login();
 * ```
 *
 * The login can do what the caller can. To pull or push images the caller also needs
 * `cr:PullRepository` or `cr:PushRepository` on the repository's `arn`.
 */
export interface GetAuthorizationToken extends Binding.Service<
  GetAuthorizationToken,
  "Aliyun.CR.GetAuthorizationToken",
  (
    instance: InstanceTarget,
  ) => Effect.Effect<
    (
      request?: GetAuthorizationTokenRequest,
    ) => Effect.Effect<GetAuthorizationTokenResult, AliyunError>
  >
> {}
export const GetAuthorizationToken = Binding.Service<GetAuthorizationToken>(
  "Aliyun.CR.GetAuthorizationToken",
);
