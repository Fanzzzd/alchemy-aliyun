import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import * as Aliyun from "../src/index.ts";
import { adopting, byHand, idsOf, network, rightAfter, rowOf } from "./network.ts";
import { failure, halfway, inCloud, lost, type World } from "./world.ts";

const { VPC } = Aliyun;
const systemTableOf = (w: World) => "vtb-system-" + idsOf(w, "vpc")[0];
describe("RouteTable", () => {
  type Change = Partial<Aliyun.VPC.RouteTableProps> & {
    uses?: ("one" | "two")[];
    away?: true;
  };
  const table = ({ uses = ["one"], away, ...change }: Change) =>
    Effect.gen(function* () {
      const net = yield* network;
      const other = yield* VPC.Vpc("Other", { cidrBlock: "10.1.0.0/16" });
      return yield* VPC.RouteTable("Private", {
        name: "private",
        vpcId: away ? other.vpcId : net.vpcId,
        vSwitchIds: uses.map((name) => net[name]),
        ...change,
      });
    });
  const switchesOf = (w: World, id: string): string[] =>
    (rowOf(w, id).VSwitchIds as unknown as string[]).map((vswitch) => rowOf(w, vswitch).CidrBlock);
  it(
    "is created for its switches, changes in place, is replaced and goes",
    inCloud(async (w) => {
      let change: Change = {};
      const stack = Effect.suspend(() => table(change));
      expect((await w.deploy(stack)).outputs).toMatchObject({
        routeTableId: "vtb-1",
        name: "private",
        description: "",
        status: "Available",
        vSwitchIds: [expect.stringMatching(/^vsw-/)],
      });
      expect(switchesOf(w, "vtb-1")).toEqual(["10.0.1.0/24"]);
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 5 });
      expect(await w.drifted(stack)).toEqual([]);
      change = { uses: ["two"], name: "two", description: "one" };
      expect(await w.deploy(stack)).toMatchObject({
        summary: { update: 1 },
        outputs: { routeTableId: "vtb-1", name: "two", description: "one" },
      });
      expect(switchesOf(w, "vtb-1")).toEqual(["10.0.2.0/24"]);
      // Somebody took the switch off.
      rowOf(w, "vtb-1").VSwitchIds = [] as unknown as string;
      expect(await w.drifted(stack)).toEqual(["Private"]);
      change = { uses: ["two"] };
      await w.deploy(stack);
      expect(switchesOf(w, "vtb-1")).toEqual(["10.0.2.0/24"]);
      change = { uses: [], away: true };
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 1 });
      expect(idsOf(w, "vtb")).toEqual(["vtb-2"]);
      await w.destroy(stack);
      expect(w.cloud.net.size).toBe(0);
    }),
  );
  it(
    "frees its switches first when its replacement wants them",
    inCloud(async (w) => {
      await w.deploy(table({}));
      byHand(w, "CreateRouteTable", { VpcId: rowOf(w, "vtb-1").VpcId });
      const since = w.cloud.actions.length;
      await w.adopt(table({ adoptId: "vtb-2" }));
      expect(w.cloud.actions.slice(since).filter((a) => a.endsWith("RouteTable"))).toEqual([
        "UnassociateRouteTable",
        "DeleteRouteTable",
        "AssociateRouteTable",
      ]);
      expect(idsOf(w, "vtb")).toEqual(["vtb-2"]);
      expect(switchesOf(w, "vtb-2")).toEqual(["10.0.1.0/24"]);
    }),
  );
  it(
    "leaves the switches alone that somebody else put there",
    inCloud(async (w) => {
      await w.deploy(table({}));
      const two = idsOf(w, "vsw").find((id) => rowOf(w, id).CidrBlock === "10.0.2.0/24") ?? "";
      byHand(w, "AssociateRouteTable", { RouteTableId: "vtb-1", VSwitchId: two });
      expect(await w.drifted(table({}))).toEqual([]);
      await w.deploy(table({ uses: [] }));
      expect(switchesOf(w, "vtb-1")).toEqual(["10.0.2.0/24"]);
      await expect(w.destroy(table({ uses: [] }))).rejects.toThrow(/IncorrectRouteTableStatus/);
      expect(idsOf(w, "vtb")).toEqual(["vtb-1"]);
    }),
  );
  it(
    "goes on with a table that nobody heard of, and leaves none behind",
    inCloud(async (w) => {
      w.cloud.services.settings.pageSize = 1;
      w.cloud.faults.set("CreateRouteTable", [lost, lost, lost, lost, lost]);
      expect(await failure(w, table({}))).toContain("InternalError");
      await w.deploy(table({}));
      expect(idsOf(w, "vtb")).toEqual(["vtb-1"]);
      await w.destroy(table({}));
      w.cloud.faults.set("AssociateRouteTable", [{ status: 403, code: "AccessDenied" }]);
      expect(await failure(w, table({}))).toContain("AccessDenied");
      await w.destroy(table({}));
      expect(w.cloud.net.size).toBe(0);
    }),
  );
  it(
    "waits for the table and its switches",
    inCloud(async (w) => {
      w.cloud.services.settings.pendingReads = 1;
      await w.deploy(table({ uses: ["one", "two"] }));
      expect(switchesOf(w, "vtb-1")).toEqual(["10.0.1.0/24", "10.0.2.0/24"]);
      w.cloud.services.settings.pendingReads = 0;
      w.cloud.faults.set("UnassociateRouteTable", [
        { status: 400, code: "IncorrectVSwitchStatus" },
      ]);
      await w.destroy(table({ uses: ["one", "two"] }));
      expect(w.cloud.net.size).toBe(0);
    }),
    60_000,
  );
  it(
    "is taken over only when told to, and never when it is the table of the VPC itself",
    inCloud(async (w) => {
      await w.deploy(network);
      byHand(w, "CreateRouteTable", { VpcId: idsOf(w, "vpc")[0] });
      const adopt = (change: Change) => table({ uses: [], adoptId: "vtb-1", ...change });
      expect(await failure(w, adopt({}))).toContain("not owned");
      expect(await adopting(w, adopt({ away: true }))).toContain("must exist in the requested VPC");
      expect(await adopting(w, adopt({ adoptId: systemTableOf(w) }))).toContain(
        "is the system route table",
      );
      expect((await w.adopt(adopt({}))).outputs).toMatchObject({ name: "private" });
      await w.destroy(adopt({}));
      expect(w.cloud.net.size).toBe(0);
    }),
  );
});

describe("RouteEntry", () => {
  type Change = Partial<Aliyun.VPC.RouteEntryProps> & { to?: "a" | "b"; from?: "a" | "b" };
  const route = ({ to = "a", from = "a", ...change }: Change, present = true) =>
    Effect.gen(function* () {
      const net = yield* network;
      const nat = (id: string) =>
        VPC.NatGateway(id, { vpcId: net.vpcId, vSwitchId: net.one, networkType: "intranet" });
      const nats = { a: yield* nat("NatA"), b: yield* nat("NatB") };
      const tableOf = (id: string) => VPC.RouteTable(id, { vpcId: net.vpcId });
      const tables = { a: yield* tableOf("TableA"), b: yield* tableOf("TableB") };
      if (!present) return;
      return yield* VPC.RouteEntry("Internet", {
        routeTableId: tables[from].routeTableId,
        destinationCidrBlock: "0.0.0.0/0",
        nextHopType: "NatGateway",
        nextHopId: nats[to].natGatewayId,
        ...change,
      });
    });
  const routes = (w: World) => idsOf(w, "rte").map((id) => rowOf(w, id));
  it(
    "is created, changes in place, is replaced and goes before its table and its gateway",
    inCloud(async (w) => {
      let change: Change = {};
      const stack = Effect.suspend(() => route(change));
      expect((await w.deploy(stack)).outputs).toMatchObject({
        routeEntryId: "rte-1",
        destinationCidrBlock: "0.0.0.0/0",
        nextHopType: "NatGateway",
        nextHopId: expect.stringMatching(/^ngw-/),
        name: expect.stringMatching(/^world-internet-/),
        description: "",
        status: "Available",
      });
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 8 });
      expect(await w.drifted(stack)).toEqual([]);
      change = { name: "out", description: "to the internet" };
      expect(await w.deploy(stack)).toMatchObject({ summary: { update: 1 }, outputs: change });
      const orderOf = async () => {
        const since = w.cloud.actions.length;
        expect((await w.deploy(stack)).summary).toMatchObject({ replace: 1 });
        return w.cloud.actions.slice(since).filter((action) => action.endsWith("RouteEntry"));
      };
      // A table has one route for a destination.
      change = { to: "b" };
      expect(await orderOf()).toEqual(["DeleteRouteEntry", "CreateRouteEntry"]);
      change = { to: "b", destinationCidrBlock: "192.0.2.0/24" };
      expect(await orderOf()).toEqual(["CreateRouteEntry", "DeleteRouteEntry"]);
      change = { ...change, from: "b" };
      expect(await orderOf()).toEqual(["CreateRouteEntry", "DeleteRouteEntry"]);
      expect(routes(w)).toHaveLength(1);
      await w.destroy(stack);
      expect(w.cloud.net.size).toBe(0);
    }),
  );
  it(
    "takes over only a route that already is what was asked for",
    inCloud(async (w) => {
      await w.deploy(route({}, false));
      const [first, second] = idsOf(w, "ngw");
      const there = { DestinationCidrBlock: "192.0.2.0/24", NextHopType: "NatGateway" };
      for (const RouteTableId of idsOf(w, "vtb"))
        byHand(w, "CreateRouteEntry", { ...there, RouteTableId, NextHopId: first });
      const taking = (nextHopId: string) =>
        route({ nextHopId, destinationCidrBlock: "192.0.2.0/24", name: "mine" });
      expect(await failure(w, taking(first))).toContain("not owned");
      expect(await adopting(w, taking(second))).toContain(`already goes to ${first} and not to`);
      expect(routes(w).map((row) => row.NextHopId)).toEqual([first, first]);
      expect((await w.adopt(taking(first))).outputs).toMatchObject({ name: "mine" });
      expect(w.count("CreateRouteEntry")).toBe(0);
      // The routes to the switches of a VPC are not anybody's to take.
      const local = route({ destinationCidrBlock: "10.0.1.0/24", name: "local" });
      expect(await adopting(w, local)).toContain("belongs to Alibaba Cloud");
    }),
  );
  /** Give every table a new route to one of the gateways, as somebody else would. */
  const byOthers = (w: World, NextHopId: string, DestinationCidrBlock = "0.0.0.0/0") => {
    for (const row of routes(w))
      if (row.RouteEntryName === "by-hand") w.cloud.net.delete(row.RouteEntryId);
    const to = { DestinationCidrBlock, NextHopType: "NatGateway", NextHopId };
    for (const RouteTableId of idsOf(w, "vtb"))
      byHand(w, "CreateRouteEntry", { ...to, RouteTableId, RouteEntryName: "by-hand" });
  };
  const names = (w: World) => routes(w).map((row) => row.RouteEntryName);
  const isLook = (action: string, form: Record<string, string>) =>
    action === "DescribeRouteEntryList" && Boolean(form.DestinationCidrBlock);
  it.each([{}, { name: "mine" }])(
    "does not take over a route that appears after the look for one: %j",
    (named) =>
      inCloud(async (w) => {
        await w.deploy(route({}, false));
        const [nextHopId] = idsOf(w, "ngw");
        rightAfter(w, isLook, () => byOthers(w, nextHopId));
        const wanted = route({ nextHopId, ...named });
        expect(await failure(w, wanted)).toContain("this resource did not create it");
        expect(names(w)).toEqual(["by-hand", "by-hand"]);
        expect([w.count("CreateRouteEntry"), w.count("ModifyRouteEntry")]).toEqual([0, 0]);
        // Nor does the state have it, or this would be an update.
        expect(await failure(w, wanted)).toContain("not owned");
        const taken = await w.adopt(route({ nextHopId, name: "taken" }));
        expect(taken.outputs).toMatchObject({ name: "taken" });
        expect(w.count("CreateRouteEntry")).toBe(0);
      })(),
  );
  it(
    "takes over the route that was approved in a replacement, and none in its place",
    inCloud(async (w) => {
      await w.deploy(route({}, false));
      const [first, second] = idsOf(w, "ngw");
      const to = (nextHopId: string, destinationCidrBlock: string) =>
        route({ nextHopId, destinationCidrBlock, name: "mine" });
      const [one, two] = ["192.0.2.0/24", "198.51.100.0/24"];
      await w.deploy(to(first, one));
      // Another target: the table takes both routes, and Alchemy hands on what was approved.
      byOthers(w, first, two);
      expect(await failure(w, to(first, two))).toContain("not owned");
      await w.adopt(to(first, two));
      expect(names(w).toSorted()).toEqual(["by-hand", "mine"]);

      // Another gateway for the same target: the old route goes first, and nothing is handed on.
      const isDelete = (action: string) => action === "DeleteRouteEntry";
      rightAfter(w, isDelete, () => byOthers(w, second, two));
      const swapped = await adopting(w, to(second, two));
      expect(swapped).toContain("this resource did not create it");
      expect(names(w)).toEqual(["by-hand", "by-hand"]);
      expect([w.count("CreateRouteEntry"), w.count("ModifyRouteEntry")]).toEqual([1, 1]);
      await w.adopt(to(second, two));
      expect(names(w).toSorted()).toEqual(["by-hand", "mine"]);
    }),
  );
  it(
    "takes over the route that came with an internet gateway",
    inCloud(async (w) => {
      const stack = Effect.gen(function* () {
        const { vpcId, one } = yield* network;
        const { natGatewayId } = yield* VPC.NatGateway("Nat", { vpcId, vSwitchId: one });
        return natGatewayId;
      });
      await w.deploy(stack);
      expect(routes(w)).toMatchObject([{ RouteTableId: systemTableOf(w), NextHopId: "ngw-1" }]);
      const declared = Effect.gen(function* () {
        const nextHopId = yield* stack;
        yield* VPC.RouteEntry("Internet", {
          routeTableId: systemTableOf(w),
          destinationCidrBlock: "0.0.0.0/0",
          nextHopType: "NatGateway",
          nextHopId,
        });
      });
      expect(await failure(w, declared)).toContain("not owned");
      await w.adopt(declared);
      expect(w.count("CreateRouteEntry")).toBe(0);
      await w.destroy(declared);
      expect(w.cloud.net.size).toBe(0);
    }),
  );
  it(
    "goes on with a route that nobody heard of, and leaves none behind",
    inCloud(async (w) => {
      // Every page has one route, and those to the switches come first.
      w.cloud.services.settings.pageSize = 1;
      w.cloud.faults.set("CreateRouteEntry", [lost, lost, lost, lost, lost]);
      expect(await failure(w, route({}))).toContain("InternalError");
      await w.deploy(route({}));
      expect(routes(w)).toHaveLength(1);
      await w.destroy(route({}));
      w.cloud.faults.set("DescribeRouteEntryList", halfway());
      await failure(w, route({}));
      await w.destroy(route({}));
      expect(w.cloud.net.size).toBe(0);
    }),
  );
  it(
    "makes one change to a network at a time, and waits for others",
    inCloud(async (w) => {
      const busy = { status: 400, code: "IncorrcetRouteEntryStatus" };
      const several = Effect.gen(function* () {
        const { vpcId, one } = yield* network;
        const { routeTableId } = yield* VPC.RouteTable("Table", { vpcId });
        const nat = yield* VPC.NatGateway("Nat", {
          vpcId,
          vSwitchId: one,
          networkType: "intranet",
        });
        for (const n of [1, 2, 3])
          yield* VPC.RouteEntry("To" + n, {
            routeTableId,
            destinationCidrBlock: `192.0.${n}.0/24`,
            nextHopType: "NatGateway",
            nextHopId: nat.natGatewayId,
          });
      });
      w.cloud.faults.set("CreateRouteEntry", [{ status: 400, code: "TaskConflict" }]);
      await w.deploy(several);
      expect(routes(w)).toHaveLength(3);
      w.cloud.faults.set("DeleteRouteEntry", [busy, busy]);
      await w.destroy(several);
      expect([w.count("DeleteRouteEntry"), w.cloud.net.size]).toEqual([5, 0]);
    }),
  );
});
