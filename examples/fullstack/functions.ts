// The code of the three functions in alchemy.run.ts. A function names a bucket or a secret from
// its environment and uses the bindings that alchemy.run.ts declares for it. Its RAM role
// allows nothing else.
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import * as AliyunBindings from "alchemy-aliyun/Bindings";
import * as KMS from "alchemy-aliyun/KMS";
import * as OSS from "alchemy-aliyun/OSS";
import { Effect, Redacted } from "effect";

const FOLDER = "uploads/";
const setting = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};
const uploads = () => ({ bucketName: setting("UPLOADS_BUCKET") });
/** Run a program with the credentials of this invocation. */
const run = <A, E>(context: AliyunBindings.FcInvocationContext, program: Effect.Effect<A, E>) =>
  Effect.runPromise(program.pipe(Effect.provideService(AliyunBindings.FcInvocation, context)));

const secret = Effect.fn(function* (variable: string) {
  const getSecretValue = yield* KMS.GetSecretValue({ secretName: setting(variable) });
  return (yield* getSecretValue()).secretData;
});
const digest = (text: string) => createHash("sha256").update(text).digest();

/** The parts of an HTTP request that this example uses, as Function Compute passes them on. */
interface HttpRequest {
  rawPath: string;
  headers?: Record<string, string>;
  requestContext: { http: { method: string } };
}
const answer = (statusCode: number, body: unknown) => ({
  statusCode,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
/**
 * - `GET /ready` checks that the connection strings can be read;
 * - `POST /uploads` answers with a name, and a URL to upload a file to with these headers;
 * - `GET /uploads/<name>` answers with a URL to download it from.
 */
export const web = (event: Uint8Array, context: AliyunBindings.FcInvocationContext) => {
  const {
    rawPath,
    headers = {},
    requestContext,
  }: HttpRequest = JSON.parse(Buffer.from(event).toString("utf8"));
  const given = Object.entries(headers).find(([name]) => name.toLowerCase() === "authorization");
  const program = Effect.gen(function* () {
    const token = yield* secret("APP_TOKEN_SECRET");
    const expected = "Bearer " + Redacted.value(token);
    if (!timingSafeEqual(digest(given?.[1] ?? ""), digest(expected)))
      return answer(401, { error: "Unauthorized" });

    switch (
      `${requestContext.http.method} ${rawPath.replace(/^\/uploads\/[\w-]+$/, "/uploads/*")}`
    ) {
      case "GET /ready": {
        // Give these to the clients of your choice, such as `pg` and `ioredis`.
        yield* secret("DATABASE_URL_SECRET");
        yield* secret("CACHE_URL_SECRET");
        return answer(200, { ready: true });
      }
      case "POST /uploads": {
        const presign = yield* OSS.PresignPutObject(uploads());
        const name = randomUUID();
        const contentType = "application/octet-stream";
        const url = yield* presign({ key: FOLDER + name, contentType });
        return answer(201, { name, url, headers: { "content-type": contentType } });
      }
      case "GET /uploads/*": {
        const presign = yield* OSS.PresignGetObject(uploads());
        return answer(200, { url: yield* presign({ key: rawPath.slice(1), expiresIn: 300 }) });
      }
    }
    return answer(404, { error: "Not found" });
  });
  return run(context, program.pipe(Effect.provide([OSS.bindings, KMS.bindings])));
};

/** What Object Storage Service says about new objects. */
interface UploadEvent {
  events: { oss: { object: { key: string } } }[];
}
/** Write the size and the digest of new objects to the log. */
export const inspect = (event: Uint8Array, context: AliyunBindings.FcInvocationContext) => {
  const { events }: UploadEvent = JSON.parse(Buffer.from(event).toString("utf8"));
  const program = Effect.gen(function* () {
    const getObject = yield* OSS.GetObject(uploads());
    return yield* Effect.forEach(events, ({ oss: { object } }) =>
      Effect.map(getObject({ key: object.key }), ({ body }) => {
        const sha256 = createHash("sha256").update(body).digest("hex");
        const found = { key: object.key, size: body.byteLength, sha256 };
        console.log(JSON.stringify(found));
        return found;
      }),
    );
  });
  return run(context, program.pipe(Effect.provide(OSS.bindings)));
};

/** Delete uploads that are older than `KEEP_DAYS`, and answer with how many there were. */
export const cleanUp = (_event: Uint8Array, context: AliyunBindings.FcInvocationContext) => {
  const oldest = Date.now() - Number(setting("KEEP_DAYS")) * 86_400_000;
  const program = Effect.gen(function* () {
    const list = yield* OSS.ListObjectsV2(uploads());
    const deleteObjects = yield* OSS.DeleteObjects(uploads());
    let deleted = 0;
    let continuationToken: string | undefined;
    do {
      const page = yield* list({ prefix: FOLDER, maxKeys: 1000, continuationToken });
      const keys = page.contents
        .filter(({ lastModified }) => Date.parse(lastModified) < oldest)
        .map(({ key }) => key);
      if (keys.length) yield* deleteObjects({ keys });
      deleted += keys.length;
      continuationToken = page.nextContinuationToken;
    } while (continuationToken);
    return { deleted };
  });
  return run(context, program.pipe(Effect.provide(OSS.bindings)));
};
