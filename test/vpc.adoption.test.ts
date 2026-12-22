import { describe, expect, it } from "vitest";
import { Effect } from "effect";
import * as Aliyun from "../src/index.ts";
import { byHand, idsOf, network, rightAfter, zoneId } from "./network.ts";
import { failure, inCloud, type World } from "./world.ts";

const { VPC } = Aliyun;
type Row = Record<string, unknown>;
interface Case {
  type: string;
  /** The ID that the next one of its kind gets. */
  adoptId: string;
  /** What is deployed. The network is there before. */
  stack: Parameters<World["deploy"]>[0];
  service?: "ecs";
  create: string;
  /** What somebody else asks for, given the IDs of the VPC and its first switch. */
  form: (vpcId: string, vSwitchId: string) => Record<string, string>;
}
const cases: Case[] = [
  {
    type: "VPC.Vpc",
    adoptId: "vpc-2",
    stack: Effect.gen(function* () {
      yield* network;
      yield* VPC.Vpc("Taken", { adoptId: "vpc-2", cidrBlock: "10.9.0.0/16", name: "mine" });
    }),
    create: "CreateVpc",
    form: () => ({ CidrBlock: "10.9.0.0/16" }),
  },
  {
    type: "VPC.VSwitch",
    adoptId: "vsw-3",
    stack: Effect.gen(function* () {
      const { vpcId } = yield* network;
      const cidrBlock = "10.0.9.0/24";
      yield* VPC.VSwitch("Taken", { adoptId: "vsw-3", vpcId, zoneId, cidrBlock, name: "mine" });
    }),
    create: "CreateVSwitch",
    form: (VpcId) => ({ VpcId, ZoneId: zoneId, CidrBlock: "10.0.9.0/24" }),
  },
  {
    type: "VPC.SecurityGroup",
    adoptId: "sg-1",
    stack: Effect.gen(function* () {
      const { vpcId } = yield* network;
      yield* VPC.SecurityGroup("Taken", { adoptId: "sg-1", vpcId, name: "mine" });
    }),
    service: "ecs",
    create: "CreateSecurityGroup",
    form: (VpcId) => ({ VpcId }),
  },
  {
    type: "VPC.Eip",
    adoptId: "eip-1",
    stack: Effect.gen(function* () {
      yield* network;
      yield* VPC.Eip("Taken", { adoptId: "eip-1", name: "mine" });
    }),
    create: "AllocateEipAddress",
    form: () => ({ InstanceChargeType: "PostPaid" }),
  },
  {
    type: "VPC.NatGateway",
    adoptId: "ngw-1",
    stack: Effect.gen(function* () {
      const { vpcId, one } = yield* network;
      yield* VPC.NatGateway("Taken", { adoptId: "ngw-1", vpcId, vSwitchId: one, name: "mine" });
    }),
    create: "CreateNatGateway",
    form: (VpcId, VSwitchId) => ({
      VpcId,
      VSwitchId,
      NatType: "Enhanced",
      InternetChargeType: "PayByLcu",
      InstanceChargeType: "PostPaid",
    }),
  },
  {
    type: "VPC.RouteTable",
    adoptId: "vtb-1",
    stack: Effect.gen(function* () {
      const { vpcId, one } = yield* network;
      yield* VPC.RouteTable("Taken", { adoptId: "vtb-1", vpcId, vSwitchIds: [one], name: "mine" });
    }),
    create: "CreateRouteTable",
    form: (VpcId) => ({ VpcId }),
  },
];
/** What the rows of the network say about the switch that a stack calls `one`. */
const switchOne = (w: World) =>
  idsOf(w, "vsw").find((id) => w.cloud.net.get(id)?.CidrBlock === "10.0.1.0/24") ?? "";
const changing = /^(Create|Allocate|Modify|Reset|Associate|Authorize|Revoke|Delete|Release)/;

describe("a resource with an adoptId", () => {
  it.each(cases)(
    "leaves a $type alone that only appears after the look for it",
    ({ adoptId, stack, service, create, form }) =>
      inCloud(async (w) => {
        await w.deploy(network);
        const since = w.cloud.actions.length;
        const isLook = (action: string, asked: Row) =>
          action.startsWith("Describe") &&
          Object.values(asked).some((v) => String(v).includes(adoptId));
        rightAfter(w, isLook, () => {
          byHand(w, create, form(idsOf(w, "vpc")[0], switchOne(w)), service);
        });
        const rowNow = () => structuredClone(w.cloud.net.get(adoptId));
        const problem = await failure(w, stack);
        expect(problem).toContain(`${adoptId} is already there, and this resource did not create`);
        const row = rowNow();
        expect(row).toBeDefined();
        expect(JSON.stringify(row)).not.toContain("mine");
        // The next look finds it, and leaves the decision to the user.
        expect(await failure(w, stack)).toContain("not owned");
        expect(rowNow()).toEqual(row);
        expect(w.cloud.actions.slice(since).filter((action) => changing.test(action))).toEqual([]);
        await w.adopt(stack);
        expect(JSON.stringify(rowNow())).toContain("mine");
        expect(w.cloud.actions.slice(since)).not.toContain(create);
      })(),
  );
});
