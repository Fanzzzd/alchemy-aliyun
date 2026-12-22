import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import * as Aliyun from "../src/index.ts";
import { adopting, byHand, idsOf, network, rightAfter, rowOf } from "./network.ts";
import { failure, inCloud, lost, type World } from "./world.ts";

const { VPC } = Aliyun;
describe("Eip", () => {
  it(
    "is allocated, changes in place, is replaced and released",
    inCloud(async (w) => {
      let props: Aliyun.VPC.EipProps = { name: "out" };
      const stack = Effect.suspend(() => VPC.Eip("Out", props));
      const first = {
        allocationId: "eip-1",
        ipAddress: "198.51.100.1",
        region: "cn-hongkong",
        name: "out",
        description: "",
        bandwidth: 5,
        internetChargeType: "PayByBandwidth",
        isp: "BGP",
      };
      expect((await w.deploy(stack)).outputs).toEqual(first);
      expect(rowOf(w, "eip-1").ChargeType).toBe("PostPaid");
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 1 });
      expect(await w.drifted(stack)).toEqual([]);
      props = { name: "egress", description: "one", bandwidth: 20 };
      expect(await w.deploy(stack)).toMatchObject({
        summary: { update: 1 },
        outputs: { ...first, ...props },
      });
      props = { name: "egress", bandwidth: 20 };
      expect((await w.deploy(stack)).outputs).toMatchObject({ description: "" });
      rowOf(w, "eip-1").Bandwidth = "1";
      expect(await w.drifted(stack)).toEqual(["Out"]);
      props = { name: "out", bandwidth: 20 };
      await w.deploy(stack);
      expect(rowOf(w, "eip-1").Bandwidth).toBe("20");

      props = { internetChargeType: "PayByTraffic", bandwidth: 200 };
      expect(await w.deploy(stack)).toMatchObject({
        summary: { replace: 1 },
        outputs: { allocationId: "eip-2", internetChargeType: "PayByTraffic", bandwidth: 200 },
      });
      props = { isp: "BGP_PRO" };
      expect((await w.deploy(stack)).outputs).toMatchObject({ allocationId: "eip-3" });
      expect(idsOf(w, "eip")).toEqual(["eip-3"]);
      await w.destroy(stack);
      expect(w.cloud.net.size).toBe(0);
    }),
  );
  it(
    "is found again by its tag when nobody heard of its allocation",
    inCloud(async (w) => {
      const stack = VPC.Eip("Out", { name: "out" });
      // The same token on the next attempt gives the same address.
      w.cloud.faults.set("AllocateEipAddress", [lost]);
      await w.deploy(stack);
      expect([w.count("AllocateEipAddress"), idsOf(w, "eip")]).toEqual([2, ["eip-1"]]);
      await w.destroy(stack);

      // Others are in front of it, on pages of their own.
      w.cloud.services.settings.pageSize = 1;
      for (let n = 0; n < 3; n++) byHand(w, "AllocateEipAddress", { RegionId: "r", Name: "out" });
      w.cloud.faults.set("AllocateEipAddress", [lost, lost, lost, lost, lost]);
      expect(await failure(w, stack)).toContain("InternalError");
      expect(idsOf(w, "eip")).toHaveLength(4);
      await w.deploy(stack);
      expect(idsOf(w, "eip")).toHaveLength(4);
      await w.destroy(stack);
      expect(idsOf(w, "eip")).toHaveLength(3);
    }),
  );
  it(
    "leaves nothing behind when its create stopped halfway",
    inCloud(async (w) => {
      const stack = VPC.Eip("Out");
      const refused = { status: 403, code: "AccessDenied" };
      w.cloud.faults.set("DescribeEipAddresses", [undefined, undefined, refused]);
      expect(await failure(w, stack)).toContain("AccessDenied");
      expect(idsOf(w, "eip")).toEqual(["eip-1"]);
      await w.destroy(stack);
      expect(idsOf(w, "eip")).toEqual([]);
    }),
  );
  it(
    "is taken over only when told to, and only when it can be released again",
    inCloud(async (w) => {
      const adopt = (adoptId: string) => VPC.Eip("Out", { adoptId, name: "mine" });
      byHand(w, "AllocateEipAddress", { InstanceChargeType: "PostPaid" });
      expect(await failure(w, adopt("eip-9"))).toContain("eip-9 to adopt does not exist");
      expect(await failure(w, adopt("eip-1"))).toContain("not owned");
      expect(rowOf(w, "eip-1").Name).toBe("");
      const refusal = () => adopting(w, adopt("eip-1"));
      Object.assign(rowOf(w, "eip-1"), { ServiceManaged: 1 });
      expect(await refusal()).toContain("belongs to another service");
      Object.assign(rowOf(w, "eip-1"), { ServiceManaged: 0, ChargeType: "PrePaid" });
      expect(await refusal()).toContain("is a subscription");
      Object.assign(rowOf(w, "eip-1"), { ChargeType: "PostPaid", ISP: "BGP_PRO" });
      expect(await refusal()).toContain("the isp BGP_PRO, which cannot change");
      rowOf(w, "eip-1").ISP = "BGP";
      // None of these attempts stands in the way of the next one, or of a destroy.
      expect(w.count("AllocateEipAddress")).toBe(0);
      expect((await w.adopt(adopt("eip-1"))).outputs).toMatchObject({ name: "mine" });
      await w.destroy(adopt("eip-1"));
      expect(idsOf(w, "eip")).toEqual([]);
    }),
  );
  it(
    "is not released while something uses it, and not replaced behind the back of the stack",
    inCloud(async (w) => {
      const stack = VPC.Eip("Out", { name: "out" });
      await w.deploy(stack);
      rowOf(w, "eip-1").InstanceId = "i-by-hand";
      await expect(w.destroy(stack)).rejects.toThrow(/still on i-by-hand/);
      expect(w.count("ReleaseEipAddress")).toBe(0);
      w.cloud.net.clear();
      const changed = VPC.Eip("Out", { name: "out", bandwidth: 6 });
      expect(await failure(w, changed)).toContain("The EIP eip-1 does not exist any more");
      // Gone is gone.
      await w.destroy(stack);
    }),
  );
  it(
    "refuses a bandwidth that its billing does not take",
    inCloud(async (w) => {
      for (const bandwidth of [0, 1.5, 501])
        expect(await failure(w, VPC.Eip("Out", { bandwidth }))).toContain("from 1 to 500");
      const byTraffic = VPC.Eip("Out", { bandwidth: 201, internetChargeType: "PayByTraffic" });
      expect(await failure(w, byTraffic)).toContain("from 1 to 200");
      expect(w.count("AllocateEipAddress")).toBe(0);
    }),
  );
});

describe("NatGateway", () => {
  type Change = Partial<Aliyun.VPC.NatGatewayProps> & { uses?: ("a" | "b")[]; in?: "one" | "two" };
  /** A gateway with some of two addresses. */
  const gateway = ({ uses = ["a"], in: where = "one", ...change }: Change) =>
    Effect.gen(function* () {
      const net = yield* network;
      const eips = { a: yield* VPC.Eip("A"), b: yield* VPC.Eip("B") };
      return yield* VPC.NatGateway("Nat", {
        name: "nat",
        vpcId: net.vpcId,
        vSwitchId: net[where],
        allocationIds: uses.map((name) => eips[name].allocationId),
        ...change,
      });
    });
  const gatewayIn = (w: World) => rowOf(w, idsOf(w, "ngw")[0]);
  /** The address of each EIP that is on a gateway. */
  const bound = (w: World) =>
    idsOf(w, "eip").flatMap((id) =>
      rowOf(w, id).InstanceId ? [`${rowOf(w, id).IpAddress} ${rowOf(w, id).InstanceId}`] : [],
    );
  it(
    "is created with its addresses, changes in place and goes",
    inCloud(async (w) => {
      let change: Change = {};
      const stack = Effect.suspend(() => gateway(change));
      const { outputs } = await w.deploy(stack);
      expect(outputs).toMatchObject({
        natGatewayId: "ngw-1",
        networkType: "internet",
        eipBindMode: "MULTI_BINDED",
        snatTableId: "stb-1",
        forwardTableId: "ftb-1",
        privateIpAddress: "10.0.255.1",
        status: "Available",
        description: "",
        ipAddresses: [expect.stringMatching(/^198\.51\.100\.[12]$/)],
      });
      expect(gatewayIn(w)).toMatchObject({ NatType: "Enhanced", InstanceChargeType: "PostPaid" });
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 6 });
      expect(await w.drifted(stack)).toEqual([]);

      // The new address comes before the old one goes.
      const since = w.cloud.actions.length;
      change = { uses: ["b"], name: "two", description: "one", eipBindMode: "NAT" };
      expect(await w.deploy(stack)).toMatchObject({
        summary: { update: 1 },
        outputs: { name: "two", description: "one", eipBindMode: "NAT", natGatewayId: "ngw-1" },
      });
      expect(
        w.cloud.actions.slice(since).filter((action) => !action.startsWith("Describe")),
      ).toEqual(["ModifyNatGatewayAttribute", "AssociateEipAddress", "UnassociateEipAddress"]);
      expect(bound(w)).toHaveLength(1);
      change = { ...change, uses: [] };
      expect((await w.deploy(stack)).outputs).toMatchObject({ allocationIds: [] });
      expect(bound(w)).toEqual([]);
      await w.destroy(stack);
      expect(w.cloud.net.size).toBe(0);
    }),
  );
  it(
    "takes back only the addresses it was given",
    inCloud(async (w) => {
      const stack = gateway({});
      await w.deploy(stack);
      byHand(w, "AllocateEipAddress", { InstanceChargeType: "PostPaid" });
      byHand(w, "AssociateEipAddress", {
        AllocationId: "eip-3",
        InstanceId: "ngw-1",
        InstanceType: "Nat",
      });
      expect(await w.drifted(stack)).toEqual([]);
      expect((await w.deploy(gateway({ uses: ["b"] }))).outputs).toMatchObject({
        allocationIds: [expect.any(String)],
      });
      expect(bound(w)).toContain("198.51.100.3 ngw-1");
      // Nor does it delete a gateway that somebody else uses.
      await expect(w.destroy(gateway({ uses: ["b"] }))).rejects.toThrow(/DependencyViolation.EIPS/);
      expect(idsOf(w, "ngw")).toEqual(["ngw-1"]);
      const forced = gateway({ uses: ["b"], forceDelete: true });
      await w.deploy(forced);
      await w.destroy(forced);
      expect(idsOf(w, "ngw")).toEqual([]);
    }),
  );
  it(
    "does not delete by force for anything but true",
    inCloud(async (w) => {
      const stack = gateway({ forceDelete: "false" as unknown as boolean });
      await w.deploy(stack);
      byHand(w, "CreateSnatEntry", { SnatTableId: "stb-1", SourceCIDR: "10.0.1.0/24", SnatIp: "" });
      await expect(w.destroy(stack)).rejects.toThrow(/DependencyViolation.SnatEntry/);
      expect(idsOf(w, "snat")).toEqual(["snat-1"]);
    }),
  );
  it(
    "is replaced for another place, and frees its address first when both use it",
    inCloud(async (w) => {
      let change: Change = {};
      const stack = Effect.suspend(() => gateway(change));
      const orderOf = async () => {
        const since = w.cloud.actions.length;
        expect((await w.deploy(stack)).summary).toMatchObject({ replace: 1 });
        return w.cloud.actions.slice(since).filter((action) => action.endsWith("NatGateway"));
      };
      await w.deploy(stack);
      change = { in: "two" };
      expect(await orderOf()).toEqual(["DeleteNatGateway", "CreateNatGateway"]);
      expect(bound(w)).toEqual([expect.stringContaining("ngw-2")]);
      change = { in: "one", uses: ["b"] };
      expect(await orderOf()).toEqual(["CreateNatGateway", "DeleteNatGateway"]);
      change = { ...change, eipBindMode: "NAT" };
      expect((await w.deploy(stack)).summary).toMatchObject({ update: 1 });
      // There is no way back from this mode but a new gateway.
      change = { ...change, eipBindMode: undefined };
      expect(await orderOf()).toEqual(["DeleteNatGateway", "CreateNatGateway"]);
      change = { networkType: "intranet", uses: [] };
      expect(await orderOf()).toEqual(["CreateNatGateway", "DeleteNatGateway"]);
      expect(gatewayIn(w)).toMatchObject({ NetworkType: "intranet", EipBindMode: "" });
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 6 });
      expect(idsOf(w, "ngw")).toEqual(["ngw-5"]);
      change = { networkType: "intranet" };
      expect(await failure(w, stack)).toContain("Only an internet NAT gateway");
    }),
  );
  it(
    "goes on with a gateway that nobody heard of, and leaves none behind",
    inCloud(async (w) => {
      const stack = gateway({});
      w.cloud.faults.set("CreateNatGateway", [lost, lost, lost, lost, lost]);
      expect(await failure(w, stack)).toContain("InternalError");
      expect(idsOf(w, "ngw")).toEqual(["ngw-1"]);
      await w.deploy(stack);
      expect(idsOf(w, "ngw")).toEqual(["ngw-1"]);
      await w.destroy(stack);

      w.cloud.faults.set("AssociateEipAddress", [lost, lost, lost, lost, lost]);
      expect(await failure(w, stack)).toContain("InternalError");
      await w.destroy(stack);
      expect(w.cloud.net.size).toBe(0);
    }),
  );
  it(
    "waits for a network that is still busy",
    inCloud(async (w) => {
      const busy = { status: 400, code: "TaskConflict" };
      const creating = { status: 400, code: "IncorrectStatus.NATGW" };
      w.cloud.faults.set("CreateNatGateway", [busy, busy]);
      w.cloud.faults.set("AssociateEipAddress", [creating]);
      const stack = gateway({});
      await w.deploy(stack);
      expect(w.count("CreateNatGateway")).toBe(3);
      w.cloud.faults.set("DeleteNatGateway", [busy]);
      await w.destroy(stack);
      expect(w.cloud.net.size).toBe(0);
      // It gives up some time, and what is no wait it says at once.
      w.cloud.faults.set(
        "CreateNatGateway",
        Array.from({ length: 9 }, () => busy),
      );
      expect(await failure(w, stack)).toContain("TaskConflict");
      w.cloud.faults.set("CreateNatGateway", [{ status: 400, code: "Forbidden.NatPayBySpec" }]);
      const before = w.count("CreateNatGateway");
      expect(await failure(w, stack)).toContain("NatPayBySpec");
      expect(w.count("CreateNatGateway")).toBe(before + 1);
    }),
  );
  it(
    "is taken over only when told to, and only the one that was asked for",
    inCloud(async (w) => {
      await w.deploy(network);
      const place = { VpcId: idsOf(w, "vpc")[0], VSwitchId: idsOf(w, "vsw")[0] };
      const cheap = { NatType: "Enhanced", InternetChargeType: "PayByLcu" };
      byHand(w, "CreateNatGateway", { ...place, ...cheap, InstanceChargeType: "PostPaid" });
      const adopt = (change: Change) => gateway({ adoptId: "ngw-1", uses: [], ...change });
      const { VSwitchId } = place;
      const where = rowOf(w, VSwitchId).CidrBlock === "10.0.1.0/24" ? "one" : "two";
      const elsewhere = where === "one" ? "two" : "one";
      expect(await failure(w, adopt({ in: where }))).toContain("not owned");
      const tryTo = (change: Change) => adopting(w, adopt(change));
      expect(await tryTo({ in: elsewhere })).toContain("must exist with the requested VPC, switch");
      expect(await tryTo({ in: where, networkType: "intranet" })).toContain("and network type");
      expect(await tryTo({ in: where, adoptId: "ngw-7" })).toContain("must exist");
      rowOf(w, "ngw-1").InstanceChargeType = "PrePaid";
      expect(await tryTo({ in: where })).toContain("is a subscription");
      rowOf(w, "ngw-1").InstanceChargeType = "PostPaid";
      expect(await tryTo({ in: where })).toBe("adopted");
      expect(rowOf(w, "ngw-1").Name).toBe("nat");
    }),
  );
  it(
    "refuses an address that something else uses",
    inCloud(async (w) => {
      byHand(w, "AllocateEipAddress", { InstanceChargeType: "PostPaid" });
      rowOf(w, "eip-1").InstanceId = "i-by-hand";
      const using = (id: string) => gateway({ uses: [], allocationIds: [id] });
      expect(await failure(w, using("eip-1"))).toContain("eip-1 is on i-by-hand");
      expect(await failure(w, using("eip-9"))).toContain("The EIP eip-9 does not exist");
      expect(w.count("AssociateEipAddress")).toBe(0);
    }),
  );
  it(
    "waits until every part of it is there",
    inCloud(async (w) => {
      w.cloud.services.settings.pendingReads = 1;
      expect((await w.deploy(gateway({}))).outputs).toMatchObject({
        status: "Available",
        snatTableId: "stb-1",
        privateIpAddress: "10.0.255.1",
        ipAddresses: [expect.any(String)],
      });
      await w.destroy(gateway({}));
      expect(w.cloud.net.size).toBe(0);
    }),
    90_000,
  );
});

describe("SnatEntry", () => {
  type Change = Partial<Aliyun.VPC.SnatEntryProps> & { from?: "one" | "two"; on?: 1 | 2 };
  const egress = ({ from = "one", on = 1, ...change }: Change, count: 0 | 1 = 1) =>
    Effect.gen(function* () {
      const net = yield* network;
      const eips = [yield* VPC.Eip("A"), yield* VPC.Eip("B")];
      const nat = (id: string, n: number) =>
        VPC.NatGateway(id, {
          vpcId: net.vpcId,
          vSwitchId: net.one,
          allocationIds: [eips[n].allocationId],
        });
      const nats = [yield* nat("NatA", 0), yield* nat("NatB", 1)];
      if (!count) return;
      return yield* VPC.SnatEntry("Egress", {
        snatTableId: nats[on - 1].snatTableId,
        sourceVSwitchId: change.sourceCidr ? undefined : net[from],
        snatIps: [eips[on - 1].ipAddress],
        ...change,
      });
    });
  const entries = (w: World) => idsOf(w, "snat").map((id) => rowOf(w, id));
  it(
    "is created, changes in place, is replaced and goes before its gateway",
    inCloud(async (w) => {
      let change: Change = {};
      const stack = Effect.suspend(() => egress(change));
      expect((await w.deploy(stack)).outputs).toMatchObject({
        snatEntryId: "snat-1",
        natGatewayId: expect.stringMatching(/^ngw-/),
        name: expect.stringMatching(/^world-egress-/),
        eipAffinity: false,
        status: "Available",
      });
      expect((await w.deploy(stack)).summary).toMatchObject({ noop: 8 });
      expect(await w.drifted(stack)).toEqual([]);
      change = { name: "out", eipAffinity: true };
      expect(await w.deploy(stack)).toMatchObject({
        summary: { update: 1 },
        outputs: { snatEntryId: "snat-1", name: "out", eipAffinity: true },
      });
      change = { name: "out", eipAffinity: "true" as unknown as boolean };
      expect((await w.deploy(stack)).outputs).toMatchObject({ eipAffinity: false });

      // Two entries of a gateway must not cover the same source.
      const since = w.cloud.actions.length;
      change = { sourceCidr: "10.0.1.0/25" };
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 1 });
      const order = w.cloud.actions.slice(since).filter((action) => action.endsWith("SnatEntry"));
      expect(order).toEqual(["DeleteSnatEntry", "CreateSnatEntry"]);
      expect(entries(w)).toMatchObject([{ SourceVSwitchId: "", SourceCIDR: "10.0.1.0/25" }]);
      change = { on: 2 };
      expect((await w.deploy(stack)).summary).toMatchObject({ replace: 1 });
      expect(entries(w)).toHaveLength(1);
      await w.destroy(stack);
      expect(w.cloud.net.size).toBe(0);
    }),
  );
  it(
    "knows an entry by its generated name and takes no other without being told to",
    inCloud(async (w) => {
      await w.deploy(egress({}, 0));
      const [table] = idsOf(w, "ngw").flatMap((id) => rowOf(w, id).SnatTableIds);
      const vswitch = idsOf(w, "vsw").find((id) => rowOf(w, id).CidrBlock === "10.0.1.0/24") ?? "";
      const form = { SourceVSwitchId: vswitch, SnatIp: "", SnatEntryName: "by-hand" };
      for (const id of idsOf(w, "ngw"))
        byHand(w, "CreateSnatEntry", { ...form, SnatTableId: rowOf(w, id).SnatTableIds[0] });
      expect(table).toBeDefined();
      expect(await failure(w, egress({}))).toContain("not owned");
      expect(entries(w)).toMatchObject([{ SnatEntryName: "by-hand" }, {}]);
      expect((await w.adopt(egress({ name: "mine" }))).outputs).toMatchObject({ name: "mine" });
      expect(w.count("CreateSnatEntry")).toBe(0);
      await w.destroy(egress({ name: "mine" })).catch(() => {});
      expect(entries(w)).toMatchObject([{ SnatEntryName: "by-hand" }]);
    }),
  );
  /** Give a switch a new entry in every gateway, as somebody else would. */
  const byOthers = (w: World, cidrBlock: string) => {
    const vswitch = idsOf(w, "vsw").find((id) => rowOf(w, id).CidrBlock === cidrBlock) ?? "";
    for (const id of idsOf(w, "snat"))
      if (rowOf(w, id).SnatEntryName === "by-hand") w.cloud.net.delete(id);
    for (const id of idsOf(w, "ngw"))
      byHand(w, "CreateSnatEntry", {
        SnatTableId: rowOf(w, id).SnatTableIds[0],
        SourceVSwitchId: vswitch,
        SnatIp: "",
        SnatEntryName: "by-hand",
      });
  };
  const isLook = (action: string, form: Record<string, string>) =>
    action === "DescribeSnatTableEntries" && Boolean(form.SourceVSwitchId);
  it.each([{}, { name: "mine" }])(
    "does not take over an entry that appears after the look for one: %j",
    (named) =>
      inCloud(async (w) => {
        await w.deploy(egress({}, 0));
        rightAfter(w, isLook, () => byOthers(w, "10.0.1.0/24"));
        expect(await failure(w, egress(named))).toContain("this resource did not create it");
        expect(entries(w)).toMatchObject([{ SnatEntryId: "snat-1" }, { SnatEntryId: "snat-2" }]);
        expect(entries(w).map((row) => row.SnatEntryName)).toEqual(["by-hand", "by-hand"]);
        expect([w.count("CreateSnatEntry"), w.count("ModifySnatEntry")]).toEqual([0, 0]);
        // Nor does the state have it, or this would be an update.
        expect(await failure(w, egress(named))).toContain("not owned");
        expect((await w.adopt(egress({ name: "taken" }))).outputs).toMatchObject({ name: "taken" });
        expect(w.count("CreateSnatEntry")).toBe(0);
      })(),
  );
  it(
    "takes over the entry that was approved in a replacement, and none in its place",
    inCloud(async (w) => {
      const names = () => entries(w).map((row) => row.SnatEntryName);
      await w.deploy(egress({ name: "mine" }));
      byOthers(w, "10.0.2.0/24");
      expect(await failure(w, egress({ from: "two", name: "mine" }))).toContain("not owned");
      await w.adopt(egress({ from: "two", name: "mine" }));
      expect(names().toSorted()).toEqual(["by-hand", "mine"]);
      expect(w.count("CreateSnatEntry")).toBe(1);

      await w.deploy(egress({ name: "mine" }));
      byOthers(w, "10.0.2.0/24");
      const isDelete = (action: string) => action === "DeleteSnatEntry";
      rightAfter(w, isDelete, () => byOthers(w, "10.0.2.0/24"));
      const swapped = await adopting(w, egress({ from: "two", name: "mine" }));
      expect(swapped).toContain("this resource did not create it");
      expect(names()).toEqual(["by-hand", "by-hand"]);
      await w.adopt(egress({ from: "two", name: "mine" }));
      expect(names().toSorted()).toEqual(["by-hand", "mine"]);
    }),
  );
  it(
    "goes on with an entry that nobody heard of, and leaves none behind",
    inCloud(async (w) => {
      w.cloud.services.settings.pageSize = 1;
      const refused = { status: 403, code: "AccessDenied" };
      w.cloud.faults.set("DescribeSnatTableEntries", [undefined, undefined, refused]);
      const message = await failure(w, egress({}));
      expect(message).toContain("AccessDenied");
      expect(entries(w)).toHaveLength(1);
      await w.deploy(egress({}));
      expect(entries(w)).toHaveLength(1);
      await w.destroy(egress({}));
      w.cloud.faults.set("CreateSnatEntry", [lost, lost, lost, lost, lost]);
      expect(await failure(w, egress({}))).toContain("InternalError");
      await w.destroy(egress({}));
      expect(w.cloud.net.size).toBe(0);
    }),
  );
  it(
    "refuses what an entry cannot have",
    inCloud(async (w) => {
      const both = egress({ sourceVSwitchId: "vsw-1", sourceCidr: "10.0.1.0/24" });
      expect(await failure(w, both)).toContain("either a sourceVSwitchId or a sourceCidr");
      for (const snatIps of [[], ["everything"], ["198.51.100.1", ""]] as unknown as [string][])
        expect(await failure(w, egress({ snatIps }))).toContain("one or more IPv4 addresses");
      // An address that is not on the gateway is not one that is missing.
      expect(await failure(w, egress({ snatIps: ["192.0.2.1"] }))).toContain(
        "InvalidSnatIp.NotFound",
      );
      expect(entries(w)).toEqual([]);
    }),
  );
});
