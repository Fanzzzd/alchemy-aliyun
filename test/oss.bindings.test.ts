import { describe, expect, it } from "vitest";
import { Effect, type Layer } from "effect";
import { createHash } from "node:crypto";
import * as Aliyun from "../src/index.ts";
import { inCloud, nodeFunction, text, type World } from "./world.ts";

const { OSS, FC } = Aliyun;
const uploads = { bucketName: "uploads-test" };
const archive = { bucketName: "archive-test" };
const denied: unknown = expect.objectContaining({ status: 403, code: "AccessDenied" });

/** Deploy a function that runs as a role of its own, with the bindings `bind` asks for. */
const deployApp = <A>(
  w: World,
  bind: (buckets: {
    uploads: Aliyun.OSS.Bucket;
    archive: Aliyun.OSS.Bucket;
  }) => Effect.Effect<A, never, Layer.Success<typeof OSS.bindings>>,
) =>
  w.deploy(
    Effect.gen(function* () {
      const buckets = {
        uploads: yield* OSS.Bucket("Uploads", uploads),
        archive: yield* OSS.Bucket("Archive", archive),
      };
      yield* FC.Function(
        "App",
        Effect.gen(function* () {
          yield* bind(buckets);
          return { ...nodeFunction, functionName: "app" };
        }).pipe(Effect.provide(OSS.bindings)),
      );
    }),
  );
/** Bind an operation, and get the request that tries it. */
type Attempt<Options, Args extends unknown[] = []> = (
  bucket: Aliyun.OSS.BucketTarget,
  options?: Options,
  ...args: Args
) => Effect.Effect<Effect.Effect<unknown, unknown>, never, Layer.Success<typeof OSS.bindings>>;
const seed = (w: World, bucketName: string, key: string, body: string) =>
  w.cloud.buckets.get(bucketName)?.objects.set(key, body);
const fetched = (url: string, init?: RequestInit) =>
  Effect.promise(async () => {
    const response = await fetch(url, init);
    if (!response.ok) throw Error("status " + response.status);
  });

/** Each operation, tried on an object that exists. The value is what it needs on the objects or the bucket. */
const attempts = {
  CopyObject: (bucket: Aliyun.OSS.BucketRef) =>
    Effect.flatMap(OSS.CopyObject(bucket, bucket), (copy) =>
      copy({ sourceKey: "probe", key: "probe" }),
    ),
  DeleteObject: (bucket: Aliyun.OSS.BucketRef) =>
    Effect.flatMap(OSS.DeleteObject(bucket), (remove) => remove({ key: "probe" })),
  DeleteObjects: (bucket: Aliyun.OSS.BucketRef) =>
    Effect.flatMap(OSS.DeleteObjects(bucket), (remove) => remove({ keys: ["probe"] })),
  GetObject: (bucket: Aliyun.OSS.BucketRef) =>
    Effect.flatMap(OSS.GetObject(bucket), (get) => get({ key: "probe" })),
  HeadObject: (bucket: Aliyun.OSS.BucketRef) =>
    Effect.flatMap(OSS.HeadObject(bucket), (head) => head({ key: "probe" })),
  ListObjectsV2: (bucket: Aliyun.OSS.BucketRef) =>
    Effect.flatMap(OSS.ListObjectsV2(bucket), (list) => list()),
  PresignGetObject: (bucket: Aliyun.OSS.BucketRef) =>
    OSS.PresignGetObject(bucket).pipe(
      Effect.flatMap((presign) => presign({ key: "probe" })),
      Effect.flatMap((url) => fetched(url)),
    ),
  PresignPutObject: (bucket: Aliyun.OSS.BucketRef) =>
    OSS.PresignPutObject(bucket).pipe(
      Effect.flatMap((presign) => presign({ key: "probe" })),
      // Bytes, because fetch adds a Content-Type to text and the URL does not allow one.
      Effect.flatMap((url) => fetched(url, { method: "PUT", body: new Uint8Array(3) })),
    ),
  PutObject: (bucket: Aliyun.OSS.BucketRef) =>
    Effect.flatMap(OSS.PutObject(bucket), (put) => put({ key: "probe", body: "replaced" })),
};
/** The operations the deployed function may do on a bucket, found by doing all of them. */
async function permitted(w: World, bucket: Aliyun.OSS.BucketRef) {
  const names: string[] = [];
  for (const [name, attempt] of Object.entries(attempts)) {
    seed(w, bucket.bucketName, "probe", "probe");
    const worked = await w.runIn("app", attempt(bucket) as Effect.Effect<unknown, unknown>).then(
      () => true,
      () => false,
    );
    if (worked) names.push(name);
  }
  return names;
}

describe("GetObject", () => {
  const deployed = (test: (w: World) => Promise<void>) =>
    inCloud(async (w) => {
      await deployApp(w, (b) => OSS.GetObject(b.uploads));
      await test(w);
    });

  it(
    "reads exact bytes, settings and ranges of any key",
    deployed(async (w) => {
      const bytes = new Uint8Array([0, 255, 128, 10, 13]);
      const key = "a b/ü+%2F&=?.bin";
      await w.runWith(
        w.accountEnvironment,
        Effect.gen(function* () {
          const put = yield* OSS.PutObject(uploads);
          yield* put({
            key,
            body: bytes,
            contentType: "image/png",
            cacheControl: "no-store",
            metadata: { Owner: "me" },
          });
        }),
      );
      const [whole, part] = await w.runIn(
        "app",
        Effect.gen(function* () {
          const get = yield* OSS.GetObject(uploads);
          return [yield* get({ key }), yield* get({ key, range: "bytes=1-2" })];
        }),
      );
      expect(whole).toMatchObject({
        key,
        body: bytes,
        contentLength: 5,
        contentType: "image/png",
        cacheControl: "no-store",
        metadata: { owner: "me" },
        etag: expect.stringMatching(/^[a-f0-9]{32}$/),
      });
      expect(part.body).toEqual(new Uint8Array([255, 128]));
    }),
  );
  it(
    "may read objects of its bucket and nothing else",
    deployed(async (w) => {
      expect(w.grantsOf("app")).toEqual([
        { Effect: "Allow", Action: ["oss:GetObject"], Resource: ["acs:oss:*:*:uploads-test/*"] },
      ]);
      expect(await permitted(w, uploads)).toEqual(["GetObject", "HeadObject", "PresignGetObject"]);
      expect(await permitted(w, archive)).toEqual([]);
      expect(w.cloud.decisions).toContainEqual({
        caller: expect.stringContaining("role"),
        action: "oss:GetObject",
        resource: "acs:oss:oss-cn-hongkong:123456:archive-test/probe",
        allowed: false,
      });
    }),
  );
});

describe("HeadObject", () => {
  it(
    "describes an object without its body, and may read its bucket and nothing else",
    inCloud(async (w) => {
      await deployApp(w, (b) => OSS.HeadObject(b.uploads));
      seed(w, "uploads-test", "note.txt", "hello");
      seed(w, "archive-test", "note.txt", "hello");
      const head = (bucket: Aliyun.OSS.BucketRef, key: string) =>
        w.runIn(
          "app",
          Effect.gen(function* () {
            const head = yield* OSS.HeadObject(bucket);
            return yield* Effect.result(head({ key }));
          }),
        );
      expect(await head(uploads, "note.txt")).toMatchObject({
        success: { key: "note.txt", contentLength: 5, metadata: {} },
      });
      expect(await head(archive, "note.txt")).toMatchObject({
        failure: { _tag: "AliyunApiError", status: 403, code: "AccessDenied" },
      });
      expect(w.grantsOf("app").flatMap((s) => s.Action)).toEqual(["oss:GetObject"]);
      expect(await permitted(w, uploads)).toEqual(["GetObject", "HeadObject", "PresignGetObject"]);
      expect(await permitted(w, archive)).toEqual([]);
    }),
  );
});

describe("includeListObjects", () => {
  const reads: Record<string, Attempt<Aliyun.OSS.ListingOption>> = {
    GetObject: (bucket, options) =>
      Effect.map(OSS.GetObject(bucket, options), (get) => get({ key: "missing" })),
    HeadObject: (bucket, options) =>
      Effect.map(OSS.HeadObject(bucket, options), (head) => head({ key: "missing" })),
  };
  it.each(Object.keys(reads))(
    "lets %s list the bucket and tell a missing key from a denied one, only when asked",
    (name) =>
      inCloud(async (w) => {
        const attempt = () => w.runIn("app", Effect.flatMap(reads[name](uploads), Effect.flip));
        const listing = {
          Effect: "Allow",
          Action: ["oss:ListObjects"],
          Resource: ["acs:oss:*:*:uploads-test"],
        };
        for (const options of [undefined, {}, { includeListObjects: false }]) {
          await deployApp(w, (b) => reads[name](b.uploads, options));
          expect(w.grantsOf("app")).not.toContainEqual(listing);
          expect(await permitted(w, uploads)).not.toContain("ListObjectsV2");
          expect(await attempt()).toEqual(denied);
        }
        await deployApp(w, (b) => reads[name](b.uploads, { includeListObjects: true }));
        expect(w.grantsOf("app")).toEqual([
          { Effect: "Allow", Action: ["oss:GetObject"], Resource: ["acs:oss:*:*:uploads-test/*"] },
          listing,
        ]);
        expect(await permitted(w, uploads)).toContain("ListObjectsV2");
        expect(await permitted(w, archive)).toEqual([]);
        expect(await attempt()).toMatchObject({ _tag: "AliyunNotFoundError", code: "NoSuchKey" });
      })(),
  );
});

describe("versioned", () => {
  /** Every operation that can name a version, what it may need on top, and what it answers. */
  const operations: Record<
    string,
    { action: string; run: Attempt<Aliyun.OSS.VersionedOption, [versionId?: string]> }
  > = {
    GetObject: {
      action: "oss:GetObjectVersion",
      run: (bucket, options, versionId) =>
        Effect.map(OSS.GetObject(bucket, options), (get) =>
          Effect.map(get({ key: "a", versionId }), (r) => text(r.body)),
        ),
    },
    HeadObject: {
      action: "oss:GetObjectVersion",
      run: (bucket, options, versionId) =>
        Effect.map(OSS.HeadObject(bucket, options), (head) =>
          Effect.map(head({ key: "a", versionId }), (r) => contentOf.get(r.etag)),
        ),
    },
    PresignGetObject: {
      action: "oss:GetObjectVersion",
      run: (bucket, options, versionId) =>
        Effect.map(OSS.PresignGetObject(bucket, options), (presign) =>
          Effect.flatMap(presign({ key: "a", versionId }), (url) =>
            Effect.tryPromise({
              try: async () => {
                const response = await fetch(url);
                const body = await response.text();
                if (response.ok) return body;
                throw { status: response.status, code: JSON.parse(body).Code };
              },
              catch: (e) => e,
            }),
          ),
        ),
    },
    CopyObject: {
      action: "oss:GetObjectVersion",
      run: (bucket, options, sourceVersionId) =>
        Effect.map(OSS.CopyObject(bucket, archive, options), (copy) =>
          Effect.map(copy({ sourceKey: "a", key: "copy", sourceVersionId }), (r) =>
            contentOf.get(r.etag),
          ),
        ),
    },
    DeleteObject: {
      action: "oss:DeleteObjectVersion",
      run: (bucket, options, versionId) =>
        Effect.map(OSS.DeleteObject(bucket, options), (remove) =>
          Effect.as(remove({ key: "a", versionId }), versionId ? "old" : "new"),
        ),
    },
  };
  const contentOf = new Map(
    ["old", "new"].map((s) => [createHash("md5").update(s).digest("hex"), s]),
  );
  it.each(Object.keys(operations))("takes no text for the versioned option of %s", (name) =>
    inCloud(async (w) => {
      const { action, run } = operations[name];
      const versioned = "false" as unknown as boolean;
      await deployApp(w, (b) => run(b.uploads, { versioned }));
      expect(w.grantsOf("app").flatMap((s) => s.Action)).not.toContain(action);
    })(),
  );
  it.each(Object.keys(operations))("lets %s name a version only when asked", (name) =>
    inCloud(async (w) => {
      const { action, run } = operations[name];
      const deploy = (options?: Aliyun.OSS.VersionedOption) =>
        deployApp(w, (b) => run(b.uploads, options));
      const call = (versionId?: string) =>
        w.runIn("app", Effect.flatten(run(uploads, undefined, versionId)));
      await deploy();
      const bucket = w.cloud.buckets.get("uploads-test");
      if (!bucket) throw Error("No bucket");
      bucket.versioning = "Enabled";
      await w.runWith(
        w.accountEnvironment,
        Effect.gen(function* () {
          const put = yield* OSS.PutObject(uploads);
          expect(yield* put({ key: "a", body: "old" })).toHaveProperty("versionId");
          yield* put({ key: "a", body: "new" });
        }),
      );
      const [{ id }] = bucket.versions.get("a") ?? [];

      expect(w.grantsOf("app").flatMap((s) => s.Action)).not.toContain(action);
      w.cloud.decisions.length = 0;
      await expect(call(id)).rejects.toEqual(denied);
      expect(w.cloud.decisions.filter((d) => !d.allowed)).toEqual([
        {
          caller: expect.any(String),
          action,
          resource: "acs:oss:oss-cn-hongkong:123456:uploads-test/a",
          allowed: false,
        },
      ]);
      expect(bucket.versions.get("a")).toHaveLength(2);

      await deploy({ versioned: true });
      expect(w.grantsOf("app")).toContainEqual(
        expect.objectContaining({
          Action: expect.arrayContaining([action]),
          Resource: ["acs:oss:*:*:uploads-test/*"],
        }),
      );
      expect(await call(id)).toBe("old");
      // A request without a version works the same with and without the option.
      expect(await call()).toBe("new");
      if (name === "DeleteObject") {
        expect(bucket.versions.get("a")?.map((v) => v.object?.bytes.toString())).toEqual([
          "new",
          undefined,
        ]);
        expect(bucket.objects.has("a")).toBe(false);
      }
    })(),
  );
  it(
    "keeps the grants of one bucket bound with and without the option",
    inCloud(async (w) => {
      await deployApp(w, (b) =>
        Effect.all([
          OSS.GetObject(b.uploads, { versioned: true, includeListObjects: true }),
          OSS.GetObject(b.uploads),
          OSS.CopyObject(b.archive, b.uploads, { versioned: true }),
          OSS.CopyObject(b.archive, b.uploads),
        ]),
      );
      const granted = w
        .grantsOf("app")
        .flatMap((s) => [s.Action].flat().map((a) => a + " " + String(s.Resource)));
      expect(granted.toSorted()).toEqual([
        "oss:GetObject acs:oss:*:*:archive-test/*",
        "oss:GetObject acs:oss:*:*:uploads-test/*",
        "oss:GetObjectVersion acs:oss:*:*:archive-test/*",
        "oss:GetObjectVersion acs:oss:*:*:uploads-test/*",
        "oss:ListObjects acs:oss:*:*:uploads-test",
        "oss:PutObject acs:oss:*:*:uploads-test/*",
      ]);
    }),
  );
});

describe("PutObject", () => {
  it(
    "writes text and bytes with settings, and refuses to overwrite when asked",
    inCloud(async (w) => {
      await deployApp(w, (b) => OSS.PutObject(b.uploads));
      const outcome = await w.runIn(
        "app",
        Effect.gen(function* () {
          const put = yield* OSS.PutObject(uploads);
          const first = yield* put({ key: "a.txt", body: "one", forbidOverwrite: true });
          const second = yield* Effect.flip(
            put({ key: "a.txt", body: "two", forbidOverwrite: true }),
          );
          const badHeader = yield* Effect.flip(
            put({ key: "b.txt", body: "", metadata: { name: "é" } }),
          );
          return { first, second: second._tag, badHeader: badHeader._tag };
        }),
      );
      expect(outcome).toEqual({
        first: { etag: expect.stringMatching(/^[a-f0-9]{32}$/) },
        second: "AliyunConflictError",
        badHeader: "AliyunValidationError",
      });
      expect(w.cloud.buckets.get("uploads-test")?.objects.get("a.txt")).toBe("one");
    }),
  );
  it(
    "may write objects of its bucket and nothing else",
    inCloud(async (w) => {
      await deployApp(w, (b) => OSS.PutObject(b.uploads));
      expect(w.grantsOf("app")).toEqual([
        { Effect: "Allow", Action: ["oss:PutObject"], Resource: ["acs:oss:*:*:uploads-test/*"] },
      ]);
      expect(await permitted(w, uploads)).toEqual(["PresignPutObject", "PutObject"]);
      expect(await permitted(w, archive)).toEqual([]);
    }),
  );
});

describe("DeleteObject", () => {
  it(
    "deletes one object, even one that is already gone, and may do nothing else",
    inCloud(async (w) => {
      await deployApp(w, (b) => OSS.DeleteObject(b.uploads));
      seed(w, "uploads-test", "a", "1");
      seed(w, "uploads-test", "b", "2");
      await w.runIn(
        "app",
        Effect.gen(function* () {
          const remove = yield* OSS.DeleteObject(uploads);
          yield* remove({ key: "a" });
          yield* remove({ key: "a" });
        }),
      );
      expect([...(w.cloud.buckets.get("uploads-test")?.objects.keys() ?? [])]).toEqual(["b"]);
      expect(w.grantsOf("app")).toEqual([
        { Effect: "Allow", Action: ["oss:DeleteObject"], Resource: ["acs:oss:*:*:uploads-test/*"] },
      ]);
      expect(await permitted(w, uploads)).toEqual(["DeleteObject", "DeleteObjects"]);
      expect(await permitted(w, archive)).toEqual([]);
    }),
  );
});

describe("DeleteObjects", () => {
  it(
    "deletes any number of keys in batches of 1000, and may do nothing else",
    inCloud(async (w) => {
      await deployApp(w, (b) => OSS.DeleteObjects(b.uploads));
      const keys = Array.from({ length: 1001 }, (_, i) => `<${i}>&"é"`);
      for (const key of [...keys, "kept"]) seed(w, "uploads-test", key, "x");
      const before = w.cloud.actions.length;
      await w.runIn(
        "app",
        Effect.gen(function* () {
          const remove = yield* OSS.DeleteObjects(uploads);
          yield* remove({ keys });
          yield* remove({ keys: [] });
        }),
      );
      expect(w.cloud.actions.length - before).toBe(2);
      expect([...(w.cloud.buckets.get("uploads-test")?.objects.keys() ?? [])]).toEqual(["kept"]);
      expect(await permitted(w, uploads)).toEqual(["DeleteObject", "DeleteObjects"]);
      expect(await permitted(w, archive)).toEqual([]);
    }),
  );
});

describe("ListObjectsV2", () => {
  it(
    "pages through keys, groups prefixes, and may do nothing else",
    inCloud(async (w) => {
      await deployApp(w, (b) => OSS.ListObjectsV2(b.uploads));
      for (const key of ["a/1", "a/2", "b & c", "d/1", "é"]) seed(w, "uploads-test", key, "xy");
      const { pages, grouped, after } = await w.runIn(
        "app",
        Effect.gen(function* () {
          const list = yield* OSS.ListObjectsV2(uploads);
          const pages: string[][] = [];
          let continuationToken: string | undefined;
          do {
            const page = yield* list({ maxKeys: 2, continuationToken });
            pages.push(page.contents.map((o) => o.key));
            continuationToken = page.nextContinuationToken;
          } while (continuationToken);
          return {
            pages,
            grouped: yield* list({ delimiter: "/", maxKeys: 10 }),
            after: yield* list({ prefix: "a/", startAfter: "a/1" }),
          };
        }),
      );
      expect(pages).toEqual([["a/1", "a/2"], ["b & c", "d/1"], ["é"]]);
      expect(grouped.commonPrefixes).toEqual(["a/", "d/"]);
      expect(grouped.contents.map((o) => o.key)).toEqual(["b & c", "é"]);
      expect(after).toMatchObject({
        isTruncated: false,
        contents: [{ key: "a/2", size: 2, storageClass: "Standard" }],
      });
      expect(w.grantsOf("app")).toEqual([
        { Effect: "Allow", Action: ["oss:ListObjects"], Resource: ["acs:oss:*:*:uploads-test"] },
      ]);
      expect(await permitted(w, uploads)).toEqual(["ListObjectsV2"]);
      expect(await permitted(w, archive)).toEqual([]);
    }),
  );
});

describe("CopyObject", () => {
  it(
    "reads only the source and writes only the destination",
    inCloud(async (w) => {
      await deployApp(w, (b) => OSS.CopyObject(b.uploads, b.archive));
      expect(w.grantsOf("app")).toEqual([
        { Effect: "Allow", Action: ["oss:GetObject"], Resource: ["acs:oss:*:*:uploads-test/*"] },
        { Effect: "Allow", Action: ["oss:PutObject"], Resource: ["acs:oss:*:*:archive-test/*"] },
      ]);
      const key = "2026/é & ü?.txt";
      seed(w, "uploads-test", key, "draft");
      const copied = await w.runIn(
        "app",
        Effect.gen(function* () {
          const archiveOf = yield* OSS.CopyObject(uploads, archive);
          return yield* archiveOf({ sourceKey: key, key: "copy" });
        }),
      );
      expect(copied.etag).toMatch(/^[a-f0-9]{32}$/);
      expect(w.cloud.buckets.get("archive-test")?.objects.get("copy")).toBe("draft");
      expect(await permitted(w, uploads)).toEqual(["GetObject", "HeadObject", "PresignGetObject"]);
      expect(await permitted(w, archive)).toEqual(["PresignPutObject", "PutObject"]);
      await expect(
        w.runIn(
          "app",
          Effect.flatMap(OSS.CopyObject(archive, uploads), (copy) =>
            copy({ sourceKey: "copy", key }),
          ),
        ),
      ).rejects.toEqual(denied);
    }),
  );
  it(
    "keeps the grants of copies in both directions",
    inCloud(async (w) => {
      const both = (b: { uploads: Aliyun.OSS.Bucket; archive: Aliyun.OSS.Bucket }) =>
        Effect.all([OSS.CopyObject(b.uploads, b.archive), OSS.CopyObject(b.archive, b.uploads)]);
      await deployApp(w, both);
      expect(w.grantsOf("app")).toEqual([
        {
          Effect: "Allow",
          Action: ["oss:GetObject", "oss:PutObject"],
          Resource: ["acs:oss:*:*:archive-test/*", "acs:oss:*:*:uploads-test/*"],
        },
      ]);
    }),
  );
  it(
    "replaces settings when asked and refuses buckets of two regions",
    inCloud(async (w) => {
      await deployApp(w, (b) => OSS.CopyObject(b.uploads, b.archive));
      seed(w, "uploads-test", "a", "1");
      const error = await w.runIn(
        "app",
        Effect.gen(function* () {
          const copy = yield* OSS.CopyObject(uploads, archive);
          yield* copy({
            sourceKey: "a",
            key: "a",
            replaceSettings: { contentType: "text/plain", metadata: { from: "uploads" } },
          });
          const far = yield* OSS.CopyObject({ ...uploads, region: "cn-shanghai" }, archive);
          return yield* Effect.flip(far({ sourceKey: "a", key: "a" }));
        }),
      );
      expect(w.cloud.buckets.get("archive-test")?.stored.get("a")?.headers).toEqual({
        "content-type": "text/plain",
        "x-oss-meta-from": "uploads",
      });
      expect(error._tag).toBe("AliyunValidationError");
    }),
  );
});

describe("PresignGetObject", () => {
  it(
    "signs a download that works without credentials, for one key and one method",
    inCloud(async (w) => {
      await deployApp(w, (b) => OSS.PresignGetObject(b.uploads));
      const key = "reports/Q1 é.pdf";
      seed(w, "uploads-test", key, "report");
      seed(w, "uploads-test", "secret", "secret");
      const url = await w.runIn(
        "app",
        Effect.gen(function* () {
          const presign = yield* OSS.PresignGetObject(uploads);
          return yield* presign({
            key,
            expiresIn: 60,
            responseContentType: "application/pdf",
            responseContentDisposition: 'attachment; filename="Q1.pdf"',
          });
        }),
      );
      const response = await fetch(url);
      expect(response.headers.get("content-type")).toBe("application/pdf");
      expect(response.headers.get("content-disposition")).toBe('attachment; filename="Q1.pdf"');
      expect(await response.text()).toBe("report");
      const statusOf = async (change: (url: URL) => void, method = "GET") => {
        const changed = new URL(url);
        change(changed);
        return (await fetch(changed, { method })).status;
      };
      expect(await statusOf(() => {})).toBe(200);
      expect(await statusOf(() => {}, "DELETE")).toBe(403);
      expect(await statusOf((u) => (u.pathname = "/uploads-test/secret"))).toBe(403);
      expect(await statusOf((u) => u.searchParams.set("x-oss-expires", "604800"))).toBe(403);
      expect(await statusOf((u) => u.searchParams.delete("response-content-type"))).toBe(403);
      expect(await statusOf((u) => u.searchParams.delete("x-oss-security-token"))).toBe(403);
    }),
  );
  it(
    "stops working when it expires, and refuses a lifetime over a week",
    inCloud(async (w) => {
      await deployApp(w, (b) => OSS.PresignGetObject(b.uploads));
      seed(w, "uploads-test", "a", "1");
      const [url, error] = await w.runIn(
        "app",
        Effect.gen(function* () {
          const presign = yield* OSS.PresignGetObject(uploads);
          return [
            yield* presign({ key: "a", expiresIn: 1 }),
            yield* Effect.flip(presign({ key: "a", expiresIn: 604801 })),
          ] as const;
        }),
      );
      expect(error._tag).toBe("AliyunValidationError");
      expect((await fetch(url)).status).toBe(200);
      await new Promise((resolve) => setTimeout(resolve, 2100));
      expect((await fetch(url)).status).toBe(403);
    }),
  );
  it(
    "may read objects of its bucket and nothing else",
    inCloud(async (w) => {
      await deployApp(w, (b) => OSS.PresignGetObject(b.uploads));
      expect(w.grantsOf("app")).toEqual([
        { Effect: "Allow", Action: ["oss:GetObject"], Resource: ["acs:oss:*:*:uploads-test/*"] },
      ]);
      expect(await permitted(w, uploads)).toEqual(["GetObject", "HeadObject", "PresignGetObject"]);
      expect(await permitted(w, archive)).toEqual([]);
    }),
  );
});

describe("PresignPutObject", () => {
  it(
    "signs an upload that must send the agreed content type",
    inCloud(async (w) => {
      await deployApp(w, (b) => OSS.PresignPutObject(b.uploads));
      const url = await w.runIn(
        "app",
        Effect.gen(function* () {
          const presign = yield* OSS.PresignPutObject(uploads);
          return yield* presign({ key: "avatar.png", contentType: "image/png" });
        }),
      );
      const upload = (contentType: string) =>
        fetch(url, { method: "PUT", headers: { "content-type": contentType }, body: "pixels" });
      expect((await upload("text/html")).status).toBe(403);
      expect(w.cloud.buckets.get("uploads-test")?.objects.size).toBe(0);
      expect((await upload("image/png")).status).toBe(200);
      expect(w.cloud.buckets.get("uploads-test")?.objects.get("avatar.png")).toBe("pixels");
      expect((await fetch(url)).status).toBe(403);
    }),
  );
  it(
    "may write objects of its bucket and nothing else",
    inCloud(async (w) => {
      await deployApp(w, (b) => OSS.PresignPutObject(b.uploads));
      expect(w.grantsOf("app")).toEqual([
        { Effect: "Allow", Action: ["oss:PutObject"], Resource: ["acs:oss:*:*:uploads-test/*"] },
      ]);
      expect(await permitted(w, uploads)).toEqual(["PresignPutObject", "PutObject"]);
      expect(await permitted(w, archive)).toEqual([]);
    }),
  );
});
