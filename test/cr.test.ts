import { describe, expect, it } from "vitest";
import { Effect, Redacted } from "effect";
import * as Aliyun from "../src/index.ts";
import { failure, halfway, inCloud, lost, nodeFunction, type World } from "./world.ts";

const { CR, FC } = Aliyun;
const instanceId = "cri-test";
const space = { instanceId, namespaceName: "shop" };
const spaces = (w: World) => [...w.cloud.services.namespaces.keys()];
const repositories = (w: World) => [...w.cloud.services.repositories.keys()];

describe("Namespace", () => {
  it(
    "is created, changes in place, repairs drift, is replaced and goes",
    inCloud(async (w) => {
      let props: Aliyun.CR.NamespaceProps = space;
      const stack = Effect.suspend(() => CR.Namespace("Shop", props));
      const first = {
        ...space,
        namespaceId: "crn-1",
        region: "cn-hongkong",
        arn: "acs:cr:cn-hongkong:123456:repository/cri-test/shop",
        instanceArn: "acs:cr:cn-hongkong:123456:instance/cri-test",
        autoCreateRepo: false,
        defaultRepoType: "PRIVATE",
      };
      expect((await w.deploy(stack)).outputs).toEqual(first);
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 1 });
      expect(await w.drifted(stack)).toEqual([]);
      w.cloud.services.namespaces.get("cri-test/shop").DefaultRepoType = "PUBLIC";
      expect(await w.drifted(stack)).toEqual(["Shop"]);
      props = { ...space, autoCreateRepo: true, defaultRepoType: "PUBLIC" };
      expect(await w.deploy(stack)).toMatchObject({
        summary: { update: 1 },
        outputs: { namespaceId: "crn-1", autoCreateRepo: true, defaultRepoType: "PUBLIC" },
      });
      // Text from an untyped caller creates no repositories.
      props = { ...space, autoCreateRepo: "true" as unknown as boolean };
      expect((await w.deploy(stack)).outputs).toEqual(first);
      props = { instanceId, namespaceName: "market" };
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 1 });
      props = { instanceId: "cri-other", namespaceName: "market" };
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 1 });
      expect(spaces(w)).toEqual(["cri-other/market"]);
      w.cloud.services.namespaces.clear();
      // Container Registry answers that with status 200.
      await w.destroy(stack);
      expect(w.count("DeleteNamespace")).toBe(3);
    }),
  );
  it(
    "is taken over only when told to, and finished when its create stopped halfway",
    inCloud(async (w) => {
      const form = { InstanceId: instanceId, NamespaceName: "shop", DefaultRepoType: "PUBLIC" };
      w.cloud.services.rpc("cr", "CreateNamespace", form);
      const stack = CR.Namespace("Shop", space);
      expect(await failure(w, stack)).toContain("not owned");
      expect((await w.adopt(stack)).outputs).toMatchObject({ defaultRepoType: "PRIVATE" });

      const generated = CR.Namespace("Generated", { instanceId });
      w.cloud.faults.set("CreateNamespace", [lost]);
      expect(await failure(w, generated)).toContain("InternalError");
      w.cloud.faults.set("GetNamespace", halfway());
      await failure(w, generated);
      await w.deploy(generated);
      expect(spaces(w)).toEqual([expect.stringMatching(/^cri-test\/world-generated-/)]);
      expect(w.count("CreateNamespace")).toBe(1);
    }),
  );
  it(
    "takes no refusal for success, and does not hide that a namespace is in use",
    inCloud(async (w) => {
      expect(await failure(w, CR.Namespace("Shop", { ...space, instanceId: "gone" }))).toContain(
        "INSTANCE_NOT_EXIST",
      );
      for (const namespaceName of ["a", "Shop", "-shop", "shop-", "a b"])
        expect(await failure(w, CR.Namespace("Bad", { instanceId, namespaceName }))).toContain(
          "A namespace has 2 to 120",
        );
      const stack = CR.Namespace("Shop", space);
      await w.deploy(stack);
      w.cloud.services.rpc("cr", "CreateRepository", {
        InstanceId: instanceId,
        RepoNamespaceName: "shop",
        RepoName: "by-hand",
      });
      await expect(w.destroy(stack)).rejects.toThrow(/NAMESPACE_NOT_EMPTY/);
      expect(spaces(w)).toEqual(["cri-test/shop"]);
    }),
  );
});

describe("Repository", () => {
  type Change = Partial<Aliyun.CR.RepositoryProps> & { namespace?: string };
  const image = ({ namespace = "shop", ...change }: Change) =>
    Effect.gen(function* () {
      const { namespaceName } = yield* CR.Namespace("Shop", {
        instanceId,
        namespaceName: namespace,
      });
      return yield* CR.Repository("Api", {
        instanceId,
        namespaceName,
        repoName: "team/api",
        ...change,
      });
    });
  it(
    "is created, changes in place, is replaced and goes",
    inCloud(async (w) => {
      let change: Change = {};
      const stack = Effect.suspend(() => image(change));
      const first = {
        ...space,
        repoName: "team/api",
        repoId: "crr-1",
        region: "cn-hongkong",
        arn: "acs:cr:cn-hongkong:123456:repository/cri-test/shop/team/api",
        instanceArn: "acs:cr:cn-hongkong:123456:instance/cri-test",
        repoType: "PRIVATE",
        summary: "team/api",
        detail: "",
        tagImmutability: false,
      };
      expect((await w.deploy(stack)).outputs).toEqual(first);
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 2 });
      expect(await w.drifted(stack)).toEqual([]);
      const settings = {
        repoType: "PUBLIC",
        summary: "The API",
        detail: "# API",
        tagImmutability: true,
      } as const;
      change = settings;
      expect(await w.deploy(stack)).toMatchObject({
        summary: { update: 1 },
        outputs: { ...first, ...settings },
      });
      w.cloud.services.repositories.get("cri-test/shop/team/api").TagImmutability = false;
      expect(await w.drifted(stack)).toEqual(["Api"]);
      change = { tagImmutability: "true" as unknown as boolean };
      expect((await w.deploy(stack)).outputs).toEqual(first);
      change = { repoName: "team/web" };
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 1 });
      // The namespace can only go when the repository in it has gone.
      change = { namespace: "market" };
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 2 });
      expect(repositories(w)).toEqual(["cri-test/market/team/api"]);
      w.cloud.services.repositories.clear();
      await w.destroy(stack);
      expect(spaces(w)).toEqual([]);
    }),
  );
  it(
    "is taken over only when told to, and finished when its create stopped halfway",
    inCloud(async (w) => {
      await w.deploy(CR.Namespace("Shop", space));
      w.cloud.services.rpc("cr", "CreateRepository", {
        InstanceId: instanceId,
        RepoNamespaceName: "shop",
        RepoName: "team/api",
        RepoType: "PUBLIC",
      });
      expect(await failure(w, image({}))).toContain("not owned");
      expect((await w.adopt(image({}))).outputs).toMatchObject({ repoType: "PRIVATE" });

      await w.destroy(image({}));
      const generated = image({ repoName: undefined });
      w.cloud.faults.set("CreateRepository", [lost]);
      expect(await failure(w, generated)).toContain("InternalError");
      await w.deploy(generated);
      expect(repositories(w)).toEqual([expect.stringMatching(/^cri-test\/shop\/world-api-/)]);
      expect(w.count("CreateRepository")).toBe(1);
      expect(w.count("UpdateRepository")).toBe(2);
    }),
  );
  it(
    "refuses names and summaries that Container Registry does not take",
    inCloud(async (w) => {
      for (const repoName of ["a", "Api", "/api", "api/", "a".repeat(65)])
        expect(await failure(w, image({ repoName }))).toContain("A repository has 2 to 64");
      for (const summary of ["", "a".repeat(101)])
        expect(await failure(w, image({ summary }))).toContain("The summary of a repository has");
      expect(repositories(w)).toEqual([]);
    }),
  );
});

describe("GetAuthorizationToken", () => {
  const login = (target: Aliyun.CR.InstanceRef, expiresInHours?: number) =>
    Effect.flatMap(CR.GetAuthorizationToken(target), (get) => get({ expiresInHours }));
  it.each(["the instance", "a namespace", "a repository"])(
    "may log in to the instance of %s and nothing else",
    (kind) =>
      inCloud(async (w) => {
        await w.deploy(
          Effect.gen(function* () {
            const namespace = yield* CR.Namespace("Shop", space);
            const repository = yield* CR.Repository("Api", {
              instanceId,
              namespaceName: namespace.namespaceName,
              repoName: "api",
            });
            const arn = Aliyun.Arn.crArn("cn-hongkong", "123456", "instance/" + instanceId);
            const target =
              { "a namespace": namespace, "a repository": repository }[kind] ??
              ({ instanceId, instanceArn: arn } satisfies Aliyun.CR.InstanceRef);
            yield* FC.Function(
              "App",
              Effect.gen(function* () {
                yield* CR.GetAuthorizationToken(target);
                return { ...nodeFunction, functionName: "app" };
              }).pipe(Effect.provide(CR.bindings)),
            );
          }),
        );
        expect(w.grantsOf("app")).toEqual([
          {
            Effect: "Allow",
            Action: ["cr:GetAuthorizationToken"],
            Resource: ["acs:cr:cn-hongkong:123456:instance/cri-test"],
          },
        ]);
        const attempts = {
          own: login({ instanceId }),
          other: login({ instanceId: "cri-tester" }),
        };
        expect(await w.permittedIn("app", attempts)).toEqual(["own"]);
        w.refuseTo("app", "cr:GetAuthorizationToken");
        expect(await w.permittedIn("app", attempts)).toEqual([]);
      })(),
  );
  it(
    "returns a login that hides its password and says when it ends",
    inCloud(async (w) => {
      const [short, long, ...errors] = await w.runWith(
        w.accountEnvironment,
        Effect.all([
          login({ instanceId }),
          login({ instanceId }, 24),
          Effect.flip(login({ instanceId }, 25)),
          Effect.flip(login({ instanceId }, 1.5)),
          Effect.flip(login({ instanceId: "gone" })),
        ]),
      );
      expect(short.username).toBe("cr_temp_user");
      expect(Redacted.value(short.password)).toMatch(/^token-/);
      expect(JSON.stringify(short)).not.toContain("token-");
      const hours = (long.expiresAt.getTime() - short.expiresAt.getTime()) / 3_600_000;
      expect(Math.round(hours)).toBe(23);
      expect(errors).toMatchObject([
        { message: "A registry login lasts 1 to 24 whole hours" },
        { message: "A registry login lasts 1 to 24 whole hours" },
        { code: "INSTANCE_NOT_EXIST", status: 404 },
      ]);
    }),
  );
});
