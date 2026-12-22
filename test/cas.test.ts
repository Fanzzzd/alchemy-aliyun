import { describe, expect, it, vi } from "vitest";
import { Effect, Redacted } from "effect";
import * as Aliyun from "../src/index.ts";
import { failure, inCloud, lost, nodeFunction, type World } from "./world.ts";

const { CAS, DNS, FC } = Aliyun;
const pem = (body: string) => `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`;
const key = (body: string) =>
  Redacted.make(`-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`);
const pair = (body: string) => ({ certificate: pem(body), privateKey: key(body) });
const names = (w: World) => [...w.cloud.services.certificates.values()].map((row) => row.Name);
const upload = (w: World, Name: string, body: string) =>
  w.cloud.services.rpc("cas", "UploadUserCertificate", {
    Name,
    Cert: pem(body),
    Key: Redacted.value(key(body)),
  });

describe("Certificate", () => {
  it(
    "is uploaded, stays, and is replaced when its content changes",
    inCloud(async (w) => {
      const { certificates } = w.cloud.services;
      let content = pair("one");
      const stack = Effect.suspend(() => CAS.Certificate("Site", content));
      const first = await w.deploy(stack);
      expect(first.outputs).toEqual({
        certificateId: 1,
        certName: expect.stringMatching(/^world-site-[a-z0-9-]+$/),
        certificate: pem("one"),
        privateKey: key("one"),
        domains: ["example.com", "*.example.com"],
        endDate: "2027-12-22",
      });
      expect(JSON.stringify(first.outputs)).not.toContain("PRIVATE KEY");
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 1 });
      expect(await w.drifted(stack)).toEqual([]);

      content = pair("two");
      expect(await w.deploy(stack)).toMatchObject({
        summary: { replace: 1 },
        outputs: { certificateId: 2, certificate: pem("two") },
      });
      // With a generated name the new one is there before the old one goes.
      const calls = w.cloud.actions.filter((a) => /^(?:Upload|Delete)User/.test(a));
      expect(calls).toEqual([
        "UploadUserCertificate",
        "UploadUserCertificate",
        "DeleteUserCertificate",
      ]);
      expect(certificates.size).toBe(1);
      content = { ...content, privateKey: key("three") };
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 1 });

      certificates.clear();
      await w.destroy(stack);
      expect(w.count("DeleteUserCertificate")).toBe(3);
    }),
  );
  it(
    "makes room for new content under a name of your own",
    inCloud(async (w) => {
      await w.deploy(CAS.Certificate("Site", { certName: "site", ...pair("one") }));
      const second = CAS.Certificate("Site", { certName: "site", ...pair("two") });
      expect((await w.deploy(second)).summary).toMatchObject({ replace: 1 });
      expect(names(w)).toEqual(["site"]);
      expect([...w.cloud.services.certificates.values()]).toMatchObject([{ Cert: pem("two") }]);
      const renamed = CAS.Certificate("Site", { certName: "shop", ...pair("two") });
      await w.deploy(renamed);
      expect(names(w)).toEqual(["shop"]);
    }),
  );
  it(
    "takes over a certificate by its exact name, on any page, only when told to",
    inCloud(async (w) => {
      const { settings, certificates } = w.cloud.services;
      settings.pageSize = 2;
      for (const name of ["site-1", "a", "b", "c", "site"]) upload(w, name, "one");
      // CAS breaks the lines of a text in its own way.
      const same = {
        certName: "site",
        certificate: pem("one").replaceAll("\n", "\r\n"),
        privateKey: key("one"),
      };
      expect(await failure(w, CAS.Certificate("Site", same))).toContain("not owned");
      expect((await w.adopt(CAS.Certificate("Site", same))).outputs).toMatchObject({
        certificateId: 5,
      });
      expect(certificates.size).toBe(5);

      // Other content under the name cannot be changed, only exchanged.
      upload(w, "other", "one");
      const other = CAS.Certificate("Other", { certName: "other", ...pair("two") });
      expect(await w.adopt(other)).toMatchObject({ outputs: { certificateId: 7 } });
      expect(names(w)).toEqual(["site-1", "a", "b", "c", "other"]);
    }),
  );
  it(
    "keeps its hands off a certificate that took the name in the meantime",
    inCloud(async (w) => {
      const { certificates } = w.cloud.services;
      upload(w, "site", "one");
      const theirs = { ...certificates.get(1) };
      const stack = CAS.Certificate("Site", { certName: "site", ...pair("two") });
      expect(await failure(w, stack)).toContain("not owned");
      // It was not there yet when the deployment looked whether the name is free.
      const unseen = () => vi.spyOn(certificates, "values").mockReturnValueOnce([].values());
      unseen();
      expect(await failure(w, stack)).toContain(
        "CAS certificate site exists with other contents. Use another name, or deploy with --adopt to replace it",
      );
      expect(w.count("ListUserCertificateOrder")).toBe(3);
      expect(w.count("DeleteUserCertificate") + w.count("UploadUserCertificate")).toBe(0);
      expect([...certificates.entries()]).toEqual([[1, theirs]]);
      // The key counts too, although CAS shows the same certificate for it.
      const rekeyed = CAS.Certificate("Rekeyed", {
        ...pair("one"),
        certName: "site",
        privateKey: key("two"),
      });
      unseen();
      expect(await failure(w, rekeyed)).toContain("exists with other contents");
      expect([...certificates.entries()]).toEqual([[1, theirs]]);

      // Told to, it replaces this one certificate, and nothing else.
      upload(w, "other", "one");
      expect(await w.adopt(stack)).toMatchObject({ outputs: { certificate: pem("two") } });
      expect(names(w)).toEqual(["other", "site"]);
      // From then on it is its own, and new contents need no permission.
      const next = CAS.Certificate("Site", { certName: "site", ...pair("three") });
      expect((await w.deploy(next)).summary).toMatchObject({ replace: 1 });
      expect(names(w)).toEqual(["other", "site"]);
      expect(w.count("DeleteUserCertificate")).toBe(2);
    }),
  );
  it(
    "uploads once when the answer gets lost, and finishes what stopped halfway",
    inCloud(async (w) => {
      const stack = CAS.Certificate("Site", pair("one"));
      // The token of the request makes the second attempt return the first certificate.
      w.cloud.faults.set("UploadUserCertificate", [lost]);
      w.cloud.faults.set("GetUserCertificateDetail", [{ status: 403, code: "Forbidden" }]);
      expect(await failure(w, stack)).toContain("Forbidden");
      expect(w.count("UploadUserCertificate")).toBe(2);
      await w.deploy(stack);
      await w.destroy(stack);
      w.cloud.faults.set("UploadUserCertificate", ["garbled"]);
      expect(await failure(w, stack)).toContain("Malformed Aliyun JSON response");
      await w.deploy(stack);
      expect(w.count("UploadUserCertificate")).toBe(3);
      expect(w.cloud.services.certificates.size).toBe(1);
    }),
  );
  it(
    "does not miss a certificate when the list ends early, and refuses long names",
    inCloud(async (w) => {
      upload(w, "site", "one");
      w.cloud.services.settings.pageSize = 0;
      const stack = CAS.Certificate("Site", { certName: "site", ...pair("two") });
      expect(await failure(w, stack)).toContain("ended before its last item");
      expect(names(w)).toEqual(["site"]);
      w.cloud.services.settings.pageSize = 50;
      const long = CAS.Certificate("Site", { certName: "a".repeat(64), ...pair("two") });
      expect(await failure(w, long)).toContain("A certificate name has 1 to 63 characters");
    }),
  );
  it(
    "serves a custom domain, which follows it to new content",
    inCloud(async (w) => {
      let content: Partial<Aliyun.CAS.CertificateProps> = {};
      let body = "one";
      const stack = Effect.suspend(() =>
        Effect.gen(function* () {
          const fn = yield* FC.Function("App", { ...nodeFunction, functionName: "app" });
          const record = yield* DNS.Record("Record", {
            name: "www.example.app",
            type: "CNAME",
            value: fn.cnameTarget,
          });
          const cert = yield* CAS.Certificate("Site", { ...pair(body), ...content });
          return yield* FC.CustomDomain("Domain", {
            domainName: record.name,
            protocol: "HTTP,HTTPS",
            routeConfig: { routes: [{ path: "/*", functionName: fn.functionName }] },
            certConfig: cert,
          });
        }),
      );
      const served = () => w.cloud.fc.get("/2023-03-30/custom-domains/www.example.app")?.certConfig;
      const expected = () => {
        const [row] = w.cloud.services.certificates.values();
        // Nothing but these three, or Function Compute refuses the request.
        return {
          certName: row.Name,
          certificate: pem(body),
          privateKey: Redacted.value(key(body)),
        };
      };
      await w.deploy(stack);
      expect(served()).toEqual(expected());
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 4 });
      for (const [next, props] of [
        ["two", {}],
        ["three", { certName: "site" }],
        ["four", { certName: "site" }],
      ] as const) {
        body = next;
        content = props;
        expect((await w.deploy(stack)).summary).toMatchObject({ replace: 1, update: 1, noop: 2 });
        expect(served()).toEqual(expected());
        expect(w.cloud.services.certificates.size).toBe(1);
      }
      await w.destroy(stack);
      expect(w.cloud.services.certificates.size).toBe(0);
    }),
  );
});
