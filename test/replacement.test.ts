import { describe, expect, it } from "vitest";
import * as Output from "alchemy/Output";
import { findProviderByType } from "alchemy/Provider";
import { Effect, Layer, Redacted } from "effect";
import { FetchHttpClient } from "effect/http";
import * as Aliyun from "../src/index.ts";
import { apiError } from "../src/Errors.ts";
import { findByToken, findInPages } from "../src/Pagination.ts";

type Row = Record<string, unknown>;
const HOME = "cn-hongkong";
const AWAY = "cn-shanghai";
/** What a provider says about new props, with no account and no network. */
const diffOf = (type: string, olds: Row, change: Row, output: Row = {}, ambient = HOME) =>
  Effect.runPromise(
    findProviderByType(type).pipe(
      Effect.flatMap(
        (provider) =>
          (provider.diff as unknown as (input: Row) => Effect.Effect<unknown>)?.({
            id: "Test",
            fqn: "Test",
            instanceId: "instance",
            olds,
            news: { ...olds, ...change },
            output: { region: HOME, ...olds, ...output },
            oldBindings: [],
            newBindings: [],
          }) ?? Effect.void,
      ),
      Effect.provide(
        Layer.provide(
          Aliyun.providers({
            accessKeyId: "test",
            accessKeySecret: Redacted.make("test"),
            region: ambient,
          }),
          FetchHttpClient.layer,
        ),
      ),
      Effect.scoped,
    ) as Effect.Effect<unknown>,
  );
const replaced = { action: "replace" };
const deletedFirst = { action: "replace", deleteFirst: true };
const notYetKnown = Output.literal("later");

const snat = {
  snatTableId: "stb-1",
  sourceVSwitchId: "vsw-1",
  snatIps: ["198.51.100.1"],
};
const route = {
  routeTableId: "vtb-1",
  destinationCidrBlock: "0.0.0.0/0",
  nextHopType: "NatGateway",
  nextHopId: "ngw-1",
};
const nat = { vpcId: "vpc-1", vSwitchId: "vsw-1", allocationIds: ["eip-1"] };
const table = { vpcId: "vpc-1", vSwitchIds: ["vsw-1"] };
const events = {
  bucket: { bucketName: "uploads" },
  function: { functionName: "app" },
  triggerName: "uploads",
};
const wired = {
  bucketName: "uploads",
  functionName: "app",
  triggerId: "1",
  triggerName: "uploads",
};
const cache = { vpcId: "vpc-1", vSwitchId: "vsw-1", zoneId: "z", deletionProtection: false };

/** Resource, old props, change, what it needs, and attributes that are not props. */
type Case = [type: string, olds: Row, change: Row, wanted: unknown, output?: Row];
describe("a change", () => {
  it.each<Case>([
    ["VPC.Eip", {}, { isp: "BGP_PRO" }, replaced],
    ["VPC.Eip", {}, { internetChargeType: "PayByTraffic" }, replaced],
    ["VPC.Eip", {}, { internetChargeType: "PayByBandwidth", isp: "BGP" }, { action: "noop" }],
    ["VPC.Eip", {}, { bandwidth: 7 }, undefined],
    // Both gateways cannot have the address at once.
    ["VPC.NatGateway", nat, { vSwitchId: "vsw-2" }, deletedFirst],
    ["VPC.NatGateway", nat, { vSwitchId: "vsw-2", allocationIds: ["eip-2"] }, replaced],
    ["VPC.NatGateway", nat, { vSwitchId: "vsw-2", allocationIds: [] }, replaced],
    ["VPC.NatGateway", nat, { vSwitchId: "vsw-2", allocationIds: notYetKnown }, deletedFirst],
    ["VPC.NatGateway", nat, { networkType: "intranet", allocationIds: [] }, replaced],
    ["VPC.NatGateway", nat, { eipBindMode: "NAT" }, undefined],
    [
      "VPC.NatGateway",
      { ...nat, eipBindMode: "NAT" },
      { eipBindMode: undefined },
      deletedFirst,
      { eipBindMode: "NAT" },
    ],
    // Two entries of a table cannot have the same source, nor two routes the same target.
    ["VPC.SnatEntry", snat, { sourceVSwitchId: "vsw-2" }, deletedFirst],
    ["VPC.SnatEntry", snat, { sourceVSwitchId: undefined, sourceCidr: "10.0.0.0/8" }, deletedFirst],
    ["VPC.SnatEntry", snat, { snatTableId: "stb-2" }, replaced],
    ["VPC.SnatEntry", snat, { snatTableId: notYetKnown }, undefined],
    ["VPC.SnatEntry", snat, { snatIps: ["198.51.100.2"] }, undefined],
    ["VPC.RouteEntry", route, { nextHopId: "ngw-2" }, deletedFirst],
    ["VPC.RouteEntry", route, { nextHopType: "Instance", nextHopId: "i-1" }, deletedFirst],
    ["VPC.RouteEntry", route, { destinationCidrBlock: "10.9.0.0/16" }, replaced],
    ["VPC.RouteEntry", route, { routeTableId: "vtb-2" }, replaced],
    ["VPC.RouteEntry", route, { description: "out" }, undefined],
    ["VPC.RouteTable", table, { vpcId: "vpc-2", vSwitchIds: ["vsw-2"] }, replaced],
    ["VPC.RouteTable", table, { adoptId: "vtb-9" }, deletedFirst],
    ["VPC.RouteTable", table, { vSwitchIds: [] }, undefined],
    ["OSS.BucketEventSource", events, { bucket: { bucketName: "other" } }, deletedFirst, wired],
    ["OSS.BucketEventSource", events, { function: { functionName: "b" } }, deletedFirst, wired],
    ["OSS.BucketEventSource", events, { triggerName: "other" }, deletedFirst, wired],
    [
      "OSS.BucketEventSource",
      events,
      { bucket: { bucketName: "other" }, function: { functionName: "b" } },
      replaced,
      wired,
    ],
    ["OSS.BucketEventSource", events, { prefix: "in/" }, { action: "update" }, wired],
    [
      "OSS.BucketEventSource",
      events,
      { events: ["oss:ObjectCreated:*"] },
      { action: "noop" },
      wired,
    ],
    ["KVStore.Instance", cache, { port: 6380 }, replaced],
    ["KVStore.Instance", cache, { port: 6379 }, { action: "noop" }],
    ["KVStore.Instance", cache, { instanceClass: "larger" }, undefined],
    ["DNS.Domain", { domainName: "a.example" }, { domainName: "b.example" }, replaced],
    ["DNS.Domain", { domainName: "a.example" }, { domainName: "A.example." }, { action: "noop" }],
  ])("of a %s from %j by %j", async (type, olds, change, wanted, output) => {
    const diff = await diffOf("Aliyun." + type, olds, change, output);
    if (wanted === undefined) expect(diff).toBeUndefined();
    else expect(diff).toEqual(wanted);
  });
});

describe("another region", () => {
  const regional: [string, Row, Row?][] = [
    ["VPC.Eip", {}],
    ["VPC.NatGateway", nat],
    ["VPC.SnatEntry", snat],
    ["VPC.RouteTable", table],
    ["VPC.RouteEntry", route],
    ["KVStore.Instance", cache],
    ["OSS.BucketEventSource", events, wired],
  ];
  it.each(regional)("replaces a %s, which nothing there stands in the way of", async (...args) => {
    const [type, olds, output] = args;
    expect(await diffOf("Aliyun." + type, olds, { region: AWAY }, output)).toEqual(replaced);
    // The profile can move although the props say nothing.
    expect(await diffOf("Aliyun." + type, olds, {}, output, AWAY)).toEqual(replaced);
    // What counts is where the resource is, and not what the old props said.
    const said = { ...olds, region: HOME };
    expect(await diffOf("Aliyun." + type, said, {}, { ...output, region: AWAY })).toEqual(replaced);
    const stays = await diffOf("Aliyun." + type, said, { region: undefined }, output);
    expect(stays).toEqual({ action: "noop" });
  });
});

describe("a list on several pages", () => {
  const pages = [["a", "b"], ["c"]];
  const numbered = (total: number, wanted: string) => {
    const asked: number[] = [];
    const search = findInPages(
      "List",
      2,
      ({ PageNumber }) => {
        asked.push(PageNumber);
        return Effect.succeed({ TotalCount: total, items: pages[PageNumber - 1] ?? [] });
      },
      (page) => page.items,
      (item) => item === wanted,
    );
    return { asked, search };
  };
  it("is read until the item is there, and no further than its end", async () => {
    const found = numbered(3, "b");
    expect([await Effect.runPromise(found.search), found.asked]).toEqual(["b", [1]]);
    const last = numbered(3, "c");
    expect([await Effect.runPromise(last.search), last.asked]).toEqual(["c", [1, 2]]);
    const none = numbered(3, "z");
    expect([await Effect.runPromise(none.search), none.asked]).toEqual([undefined, [1, 2]]);
  });
  it("fails when it ends before its last item", async () => {
    const { asked, search } = numbered(9, "z");
    expect((await Effect.runPromise(Effect.flip(search))).message).toBe(
      "List ended before its last item",
    );
    expect(asked).toEqual([1, 2, 3]);
  });
  const byToken = (next: Record<string, string | undefined>, wanted: string) => {
    const asked: string[] = [];
    const search = findByToken(
      "List",
      (token) => {
        const page = token ?? "first";
        asked.push(page);
        return Effect.succeed({ NextToken: next[page], items: [page] });
      },
      (page) => page.items,
      (item) => item === wanted,
    );
    return { asked, search };
  };
  it("follows its tokens to the end", async () => {
    const all = { first: "second", second: "third", third: "" };
    const last = byToken(all, "third");
    expect([await Effect.runPromise(last.search), last.asked.length]).toEqual(["third", 3]);
    expect(await Effect.runPromise(byToken(all, "z").search)).toBeUndefined();
  });
  it("fails when a token leads back", async () => {
    const { asked, search } = byToken({ first: "second", second: "third", third: "second" }, "z");
    expect((await Effect.runPromise(Effect.flip(search))).message).toContain("where to go on");
    expect(asked).toEqual(["first", "second", "third"]);
  });
});

describe("the code of an answer", () => {
  const classOf = (code: string, status = 400) =>
    apiError({ message: "", action: "Test", status, code })._tag;
  it.each([
    "InvalidVpcId.NotFound",
    "InvalidDomainName.NoExist",
    "IncorrectDomainUser",
    "DomainRecordNotBelongToUser",
    "DomainNotFound",
  ])("%s says that something is not there", (code) => {
    expect(classOf(code)).toBe("AliyunNotFoundError");
  });
  it.each(["InvalidDomainName.Duplicate", "DomainAddedByOthers", "DomainRecordDuplicate"])(
    "%s says that something is there already",
    (code) => {
      expect(classOf(code)).toBe("AliyunConflictError");
    },
  );
  it.each(["InvalidRegionId", "InvalidRegionId.NotFound", "InvalidAccessKeyId.NotFound"])(
    "%s says nothing about a resource, whatever its status",
    (code) => {
      expect([classOf(code), classOf(code, 404)]).toEqual(["AliyunApiError", "AliyunApiError"]);
    },
  );
});
