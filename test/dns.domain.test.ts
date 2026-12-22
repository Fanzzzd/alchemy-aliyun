import { describe, expect, it, vi } from "vitest";
import { Effect } from "effect";
import * as Aliyun from "../src/index.ts";
import { adopting, byHand, rightAfter } from "./network.ts";
import { Worker } from "./otherCloud.ts";
import {
  failure,
  inCloud,
  lost,
  nodeFunction,
  permissions,
  type Bindings,
  type World,
} from "./world.ts";

const { DNS, FC } = Aliyun;
const domainsIn = (w: World) => [...w.cloud.services.domains.keys()];
/** Every domain of the account but those that the emulated service starts with. */
const added = (w: World) => domainsIn(w).filter((name) => !["app", "example.app"].includes(name));
const recordsIn = (w: World) =>
  [...w.cloud.dns.values()].map((row) => [row.RR, row.Type, row.Value, row.TTL].join(" "));

describe("Domain", () => {
  const zone = (domainName: string, change: Partial<Aliyun.DNS.DomainProps> = {}) =>
    DNS.Domain("Zone", { domainName, ...change });
  it(
    "is added, is replaced by another one and goes",
    inCloud(async (w) => {
      const first = {
        domainName: "shop.example",
        domainId: "domain-3",
        arn: "acs:alidns::123456:domain/shop.example",
        dnsServers: ["dns1.hichina.com", "dns2.hichina.com"],
      };
      expect((await w.deploy(zone("shop.example"))).outputs).toEqual(first);
      expect((await w.deploy(zone("shop.example"))).summary).toMatchObject({ noop: 1 });
      // The same domain in another spelling is no other domain.
      expect((await w.deploy(zone("Shop.Example."))).summary).toMatchObject({ noop: 1 });
      expect(await w.drifted(zone("shop.example"))).toEqual([]);
      expect((await w.deploy(zone("shop.example", { forceDestroy: true }))).summary).toMatchObject({
        update: 1,
      });
      const since = w.cloud.actions.length;
      expect((await w.deploy(zone("market.example"))).summary).toMatchObject({ replace: 1 });
      expect(w.cloud.actions.slice(since).filter((action) => /^(Add|Delete)/.test(action))).toEqual(
        ["AddDomain", "DeleteDomain"],
      );
      expect(added(w)).toEqual(["market.example"]);
      await w.destroy(zone("market.example"));
      expect(added(w)).toEqual([]);
    }),
  );
  it(
    "leaves a domain alone that is there already, unless told to take it over",
    inCloud(async (w) => {
      const { DomainId } = w.cloud.services.domains.get("example.app");
      expect(await failure(w, zone("example.app"))).toContain("not owned");
      await w.destroy(zone("example.app"));
      expect([w.count("AddDomain"), w.count("DeleteDomain")]).toEqual([0, 0]);
      expect((await w.adopt(zone("example.app"))).outputs).toMatchObject({ domainId: DomainId });
      expect(w.count("AddDomain")).toBe(0);
      await w.destroy(zone("example.app"));
      expect(domainsIn(w)).toEqual(["app"]);
    }),
  );
  it(
    "leaves a domain alone that somebody added in the meantime",
    inCloud(async (w) => {
      // The look before the create does not see it yet.
      w.cloud.faults.set("DescribeDomainInfo", [
        { status: 400, code: "InvalidDomainName.NoExist" },
      ]);
      byHand(w, "AddDomain", { DomainName: "shop.example" }, "alidns");
      expect(await failure(w, zone("shop.example"))).toContain("InvalidDomainName.Duplicate");
      await w.destroy(zone("shop.example")).catch(() => {});
      expect(added(w)).toEqual(["shop.example"]);
      expect(w.count("DeleteDomain")).toBe(0);
    }),
  );
  it(
    "asks before it counts a domain as its own whose create got no answer",
    inCloud(async (w) => {
      w.cloud.faults.set("AddDomain", [lost]);
      expect(await failure(w, zone("shop.example"))).toContain("InternalError");
      expect([w.count("AddDomain"), added(w)]).toEqual([1, ["shop.example"]]);
      expect(await failure(w, zone("shop.example"))).toContain("not owned");
      expect(await adopting(w, zone("shop.example"))).toBe("adopted");
      await w.destroy(zone("shop.example"));
      expect(added(w)).toEqual([]);
    }),
  );
  it(
    "does not take over a domain that appears after the look for it",
    inCloud(async (w) => {
      const isLook = (action: string) => action === "DescribeDomainInfo";
      rightAfter(w, isLook, () => byHand(w, "AddDomain", { DomainName: "shop.example" }, "alidns"));
      expect(await failure(w, zone("shop.example"))).toContain("AliyunConflictError");
      expect(await failure(w, zone("shop.example"))).toContain("not owned");
      await w.destroy(zone("shop.example"));
      expect([added(w), w.count("DeleteDomain")]).toEqual([["shop.example"], 0]);
    }),
  );
  it(
    "keeps its records unless a deployment says that they may go",
    inCloud(async (w) => {
      await w.deploy(zone("shop.example"));
      const record = { DomainName: "shop.example", RR: "www", Type: "A", Value: "192.0.2.1" };
      byHand(w, "AddDomainRecord", { ...record, TTL: "600" }, "alidns");
      await expect(w.destroy(zone("shop.example"))).rejects.toThrow(/still has 1 DNS records/);
      const truthy = { forceDestroy: "true" as unknown as boolean };
      await w.deploy(zone("shop.example", truthy));
      await expect(w.destroy(zone("shop.example"))).rejects.toThrow(/Deploy forceDestroy: true/);
      expect([w.count("DeleteDomain"), recordsIn(w)]).toEqual([0, ["www A 192.0.2.1 600"]]);
      await w.deploy(zone("shop.example", { forceDestroy: true }));
      await w.destroy(zone("shop.example"));
      expect([added(w), recordsIn(w)]).toEqual([[], []]);
    }),
  );
  it(
    "goes after the records that the stack has in it",
    inCloud(async (w) => {
      const stack = Effect.gen(function* () {
        const { domainName } = yield* zone("shop.example");
        yield* DNS.Record("Www", {
          zone: domainName,
          name: "www.shop.example",
          type: "A",
          value: "192.0.2.1",
        });
      });
      await w.deploy(stack);
      expect(recordsIn(w)).toEqual(["www A 192.0.2.1 600"]);
      await w.destroy(stack);
      expect([added(w), recordsIn(w)]).toEqual([[], []]);
    }),
  );
  it(
    "does not touch a domain that somebody deleted and added again",
    inCloud(async (w) => {
      await w.deploy(zone("shop.example"));
      byHand(w, "DeleteDomain", { DomainName: "shop.example" }, "alidns");
      expect(await w.drifted(zone("shop.example"))).toEqual(["Zone"]);
      byHand(w, "AddDomain", { DomainName: "shop.example" }, "alidns");
      const changed = zone("shop.example", { forceDestroy: true });
      expect(await failure(w, changed)).toContain("Somebody else added the domain shop.example");
      await expect(w.destroy(changed)).rejects.toThrow(/Somebody else added the domain/);
      expect(w.count("DeleteDomain")).toBe(0);
      byHand(w, "DeleteDomain", { DomainName: "shop.example" }, "alidns");
      await w.destroy(changed);
    }),
  );
  it(
    "waits until a new domain shows, and refuses what is no domain",
    inCloud(async (w) => {
      w.cloud.services.settings.hiddenReads = 2;
      expect((await w.deploy(zone("shop.example"))).outputs).toMatchObject({
        domainName: "shop.example",
      });
      for (const name of ["localhost", "a b.example", "-.example"])
        expect(await failure(w, DNS.Domain("Other", { domainName: name }))).toContain(
          "Invalid domain name",
        );
      expect(w.count("AddDomain")).toBe(1);
    }),
  );
});

/** What a function may do with its domains, and what it is refused. */
const withDomain = (w: World, target: (own: Aliyun.DNS.Domain) => Aliyun.DNS.DomainTarget) =>
  w.deploy(
    Effect.gen(function* () {
      const own = yield* DNS.Domain("Zone", { domainName: "shop.example", forceDestroy: true });
      yield* FC.Function(
        "App",
        Effect.gen(function* () {
          yield* DNS.DescribeDomainRecords(target(own));
          return { ...nodeFunction, functionName: "reader" };
        }).pipe(Effect.provide(DNS.bindings)),
      );
      yield* FC.Function(
        "Writer",
        Effect.gen(function* () {
          yield* DNS.AddDomainRecord(target(own));
          return { ...nodeFunction, functionName: "writer" };
        }).pipe(Effect.provide(DNS.bindings)),
      );
    }),
  );
const list = (domain: Aliyun.DNS.DomainRef, request?: Aliyun.DNS.DescribeDomainRecordsRequest) =>
  Effect.flatMap(DNS.DescribeDomainRecords(domain), (run) => run(request));
const add = (domain: Aliyun.DNS.DomainRef, request: Aliyun.DNS.AddDomainRecordRequest) =>
  Effect.flatMap(DNS.AddDomainRecord(domain), (run) => run(request));
const www = { rr: "www", type: "A", value: "192.0.2.1" };
const arnOf = (name: string, account = "123456") => `acs:alidns::${account}:domain/${name}`;
/** References that say more or less than one domain, with what a refusal says. */
const wrongReferences: [Aliyun.DNS.DomainRef, string][] = [
  ...[
    "*",
    "*.example.app",
    "",
    ".",
    "app",
    "example.app/*",
    "example..app",
    "example.app..",
    "a b.c",
  ]
    .flatMap((domainName) => [{ domainName }, { domainName, arn: arnOf(domainName) }])
    .map((ref): [Aliyun.DNS.DomainRef, string] => [ref, "Invalid domain name"]),
  [{ domainName: undefined as unknown as string }, "Invalid domain name undefined"],
  [{ domainName: "example.app", arn: "*" }, "is not the arn of a domain"],
  [{ domainName: "example.app", arn: "" }, "is not the arn of a domain"],
  [{ domainName: "example.app", arn: "example.app" }, "is not the arn of a domain"],
  [{ domainName: "example.app", arn: "acs:alidns::123456:*" }, "is not the arn of a domain"],
  [{ domainName: "example.app", arn: arnOf("example.app") + "/*" }, "is not the arn of a domain"],
  [{ domainName: "example.app", arn: arnOf("example.app", "") }, "is not the arn of a domain"],
  [{ domainName: "example.app", arn: arnOf("*") }, "is not the arn of a domain"],
  [{ domainName: "example.app", arn: arnOf("example.app", "*") }, "is not the arn of a domain"],
  [
    { domainName: "example.app", arn: "acs:alidns:cn-hongkong:123456:domain/example.app" },
    "is not the arn of a domain",
  ],
  [{ domainName: "example.app", arn: arnOf("app") }, "are not the same domain"],
];
/** One domain, but not one of the caller. Only a request can tell. */
const elsewhere = { domainName: "example.app", arn: arnOf("example.app", "654321") };
/** What a request of a deployed bundle, which grants nothing any more, fails with. */
const refusal = async (w: World, request: Effect.Effect<unknown, Error, Bindings>) => {
  vi.stubGlobal("__ALCHEMY_RUNTIME__", true);
  try {
    return (await w.runWith(w.accountEnvironment, Effect.flip(request))).message;
  } finally {
    vi.unstubAllGlobals();
  }
};

describe("a grant on a domain", () => {
  it.each(wrongReferences)("is never made for %j", (reference, message) =>
    inCloud(async (w) => {
      for (const Binding of [DNS.DescribeDomainRecords, DNS.AddDomainRecord]) {
        const stack = FC.Function(
          "App",
          Effect.gen(function* () {
            yield* Binding(reference);
            return { ...nodeFunction, functionName: "app" };
          }).pipe(Effect.provide(DNS.bindings)),
        );
        expect(await failure(w, stack)).toContain(message);
      }
      expect(w.cloud.actions).toEqual([]);
    })(),
  );
  it(
    "names the account that deploys on every host",
    inCloud(async (w) => {
      await w.deploy(
        Worker(
          "Api",
          {},
          Effect.gen(function* () {
            yield* DNS.DescribeDomainRecords({ domainName: "Example.App." });
            return {};
          }).pipe(Effect.provide(DNS.bindings)),
        ),
      );
      expect(Object.values(permissions(w).policies).flat()).toContainEqual({
        Effect: "Allow",
        Action: ["alidns:DescribeDomainRecords"],
        Resource: [arnOf("example.app")],
      });
      expect(JSON.stringify(permissions(w).policies)).not.toContain("*");
    }),
  );
});

describe("DescribeDomainRecords", () => {
  it(
    "may list the records of its own domain and nothing else",
    inCloud(async (w) => {
      await withDomain(w, (own) => own);
      const statement = { Effect: "Allow", Resource: [arnOf("shop.example")] };
      expect(w.grantsOf("reader")).toEqual([
        { ...statement, Action: ["alidns:DescribeDomainRecords"] },
      ]);
      const own = { domainName: "shop.example" };
      const attempts = {
        list: list(own),
        other: list({ domainName: "example.app" }),
        add: add(own, www),
      };
      expect(await w.permittedIn("reader", attempts)).toEqual(["list"]);
      expect(recordsIn(w)).toEqual([]);
      w.refuseTo("reader", "alidns:DescribeDomainRecords");
      expect(await w.permittedIn("reader", attempts)).toEqual([]);
    }),
  );
  it(
    "grants a domain outside the stack by its name or by its arn",
    inCloud(async (w) => {
      await withDomain(w, () => ({ domainName: "Example.App." }));
      expect(w.grantsOf("reader")[0].Resource).toEqual([arnOf("example.app")]);
      expect(w.grantsOf("writer")[0].Resource).toEqual([arnOf("example.app")]);
      await withDomain(w, () => ({ domainName: "example.app", arn: arnOf("example.app") }));
      expect(w.grantsOf("reader")[0].Resource).toEqual([arnOf("example.app")]);
      expect(
        await w.permittedIn("reader", {
          named: list({ domainName: "example.app" }),
          exact: list({ domainName: "example.app", arn: arnOf("example.app") }),
          other: list({ domainName: "shop.example" }),
        }),
      ).toEqual(["named", "exact"]);
    }),
  );
  it(
    "finds what matches exactly, page by page",
    inCloud(async (w) => {
      const DomainName = "example.app";
      const put = (RR: string, Type: string, Value: string, more = {}) =>
        byHand(
          w,
          "AddDomainRecord",
          { DomainName, RR, Type, Value, TTL: "600", ...more },
          "alidns",
        );
      put("www", "A", "192.0.2.1", { Line: "default" });
      put("www", "TXT", "one", { Line: "default" });
      put("new.www", "A", "192.0.2.1", { Line: "default" });
      put("@", "MX", "mail.example.app", { Priority: "10", Line: "default" });
      const domain = { domainName: DomainName };
      const asked = await w.runWith(
        w.accountEnvironment,
        Effect.all([
          list(domain),
          list(domain, { rr: "www" }),
          list(domain, { rr: "www", type: "A" }),
          list(domain, { value: "mail.example.app" }),
          list(domain, { line: "telecom" }),
          list(domain, { pageSize: 3, pageNumber: 2 }),
        ]),
      );
      expect(
        asked.map((page) => page.records.map((record) => record.rr + " " + record.type)),
      ).toEqual([
        ["www A", "www TXT", "new.www A", "@ MX"],
        ["www A", "www TXT"],
        ["www A"],
        ["@ MX"],
        [],
        ["@ MX"],
      ]);
      expect(asked[5]).toEqual({
        records: [
          {
            recordId: expect.any(String),
            rr: "@",
            type: "MX",
            value: "mail.example.app",
            ttl: 600,
            line: "default",
            priority: 10,
            enabled: true,
          },
        ],
        totalCount: 4,
        pageNumber: 2,
        pageSize: 3,
      });
      expect(asked[1].records[0]).not.toHaveProperty("priority");
    }),
  );
  it(
    "refuses a wrong reference or page before it sends anything",
    inCloud(async (w) => {
      const domain = { domainName: "example.app" };
      const pages: [Aliyun.DNS.DescribeDomainRecordsRequest, string][] = [
        [{ pageNumber: 0 }, "whole number from 1"],
        [{ pageNumber: 1.5 }, "whole number from 1"],
        [{ pageSize: 0 }, "whole number up to 500"],
        [{ pageSize: 501 }, "whole number up to 500"],
      ];
      for (const [ref, message] of wrongReferences)
        expect(await refusal(w, list(ref))).toContain(message);
      expect(await refusal(w, list(elsewhere))).toContain("not in the account of the caller");
      for (const [request, message] of pages)
        expect(await refusal(w, list(domain, request))).toContain(message);
      expect(w.count("DescribeDomainRecords")).toBe(0);
    }),
  );
});

describe("AddDomainRecord", () => {
  it(
    "may add records to its own domain and nothing else",
    inCloud(async (w) => {
      await withDomain(w, (own) => own);
      expect(w.grantsOf("writer")).toEqual([
        { Effect: "Allow", Action: ["alidns:AddDomainRecord"], Resource: [arnOf("shop.example")] },
      ]);
      const own = { domainName: "shop.example" };
      const attempts = {
        add: add(own, www),
        other: add({ domainName: "example.app" }, www),
        list: list(own),
      };
      expect(await w.permittedIn("writer", attempts)).toEqual(["add"]);
      expect(recordsIn(w)).toEqual(["www A 192.0.2.1 600"]);
      w.refuseTo("writer", "alidns:AddDomainRecord");
      expect(await w.permittedIn("writer", { add: add(own, { ...www, rr: "two" }) })).toEqual([]);
    }),
  );
  it(
    "sends every setting of a record, and a priority only for MX",
    inCloud(async (w) => {
      const domain = { domainName: "example.app" };
      const answers = await w.runWith(
        w.accountEnvironment,
        Effect.all([
          add(domain, { ...www, priority: 7 }),
          add(domain, { rr: "@", type: "MX", value: "mail.example.app" }),
          add(domain, { rr: "@", type: "MX", value: "two.example.app", priority: 20, ttl: 1200 }),
          add(domain, { ...www, line: "telecom" }),
        ]),
      );
      expect(answers.map(({ recordId }) => recordId)).toEqual([...w.cloud.dns.keys()]);
      const settings = [...w.cloud.dns.values()].map((row) => [row.TTL, row.Line, row.Priority]);
      expect(settings).toEqual([
        ["600", "default", undefined],
        ["600", "default", "10"],
        ["1200", "default", "20"],
        ["600", "telecom", undefined],
      ]);
    }),
  );
  it(
    "does not repeat a request that may have arrived",
    inCloud(async (w) => {
      const domain = { domainName: "example.app" };
      for (const fault of [lost, { status: 503, code: "Throttling" }, { status: 408, code: "T" }]) {
        const before = w.count("AddDomainRecord");
        w.cloud.faults.set("AddDomainRecord", [fault]);
        const error = await w.runWith(w.accountEnvironment, Effect.flip(add(domain, www)));
        expect(error).toMatchObject({ uncertain: true });
        expect(w.count("AddDomainRecord")).toBe(before + 1);
        w.cloud.dns.clear();
      }
      // One that came too fast did not arrive.
      w.cloud.faults.set("AddDomainRecord", [{ status: 400, code: "Throttling.User" }]);
      await w.runWith(w.accountEnvironment, add(domain, www));
      expect(recordsIn(w)).toHaveLength(1);
      const again = await w.runWith(w.accountEnvironment, Effect.flip(add(domain, www)));
      expect(again).toMatchObject({ _tag: "AliyunConflictError", code: "DomainRecordDuplicate" });
    }),
  );
  it(
    "refuses a wrong reference or record before it sends anything",
    inCloud(async (w) => {
      const domain = { domainName: "example.app" };
      const records: [Aliyun.DNS.AddDomainRecordRequest, string][] = [
        [{ ...www, rr: " " }, "needs a name, a type and a value"],
        [{ ...www, type: "" }, "needs a name, a type and a value"],
        [{ ...www, value: "" }, "needs a name, a type and a value"],
        [{ ...www, ttl: 0 }, "from 1 to 86400"],
        [{ ...www, ttl: Number.NaN }, "from 1 to 86400"],
        [{ ...www, type: "MX", priority: 0 }, "from 1 to 50"],
        [{ ...www, type: "MX", priority: 51 }, "from 1 to 50"],
      ];
      for (const [ref, message] of wrongReferences)
        expect(await refusal(w, add(ref, www))).toContain(message);
      expect(await refusal(w, add(elsewhere, www))).toContain("not in the account of the caller");
      for (const [record, message] of records)
        expect(await refusal(w, add(domain, record))).toContain(message);
      expect(w.count("AddDomainRecord")).toBe(0);
    }),
  );
});
