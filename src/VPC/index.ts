import { Resource } from "alchemy/Resource";
import { Unowned } from "alchemy/AdoptPolicy";
import { Effect } from "effect";
import { z } from "zod";
import { approved, ifItFits, physical, provider, optional, replacement } from "../Lifecycle.js";
import { invalid } from "../Errors.js";
import type { Client } from "../Protocol/client.js";
import { deletion, destroy, getSwitch, ready, type Base } from "./api.js";

export * from "./Eip.js";
export * from "./NatGateway.js";
export * from "./SnatEntry.js";
export * from "./RouteTable.js";
export * from "./RouteEntry.js";

export interface VpcProps extends Base {
  cidrBlock: string;
}
export interface VSwitchProps extends VpcProps {
  vpcId: string;
  zoneId: string;
}
export interface Rule {
  ipProtocol: "tcp" | "udp" | "icmp" | "all";
  portRange: string;
  sourceCidrIp: string;
  policy?: "accept" | "drop";
  priority?: number;
}
export interface SecurityGroupProps extends Base {
  vpcId: string;
  ingress?: Rule[];
}
type Network<P> = Omit<P, "adoptId"> & {
  region: string;
  name: string;
  status: string;
};
/** A virtual private cloud, the network of everything else here. */
export type Vpc = Resource<"Aliyun.VPC.Vpc", VpcProps, Network<VpcProps> & { vpcId: string }>;
/** A range of addresses of a VPC in one zone. */
export type VSwitch = Resource<
  "Aliyun.VPC.VSwitch",
  VSwitchProps,
  Network<VSwitchProps> & { vSwitchId: string }
>;
/**
 * A security group of a VPC. Inbound IPv4 rules that `ingress` does not list are taken off.
 */
export type SecurityGroup = Resource<
  "Aliyun.VPC.SecurityGroup",
  SecurityGroupProps,
  Network<SecurityGroupProps> & { securityGroupId: string }
>;
export const Vpc = Resource<Vpc>("Aliyun.VPC.Vpc");
export const VSwitch = Resource<VSwitch>("Aliyun.VPC.VSwitch");
export const SecurityGroup = Resource<SecurityGroup>("Aliyun.VPC.SecurityGroup");

const vpcs = z.object({
  Vpcs: z.object({
    Vpc: z.array(
      z.object({
        VpcId: z.string(),
        Description: z.string().optional(),
        Status: z.string(),
        CidrBlock: z.string(),
        VpcName: z.string(),
      }),
    ),
  }),
});
const groups = z.object({
  SecurityGroups: z.object({
    SecurityGroup: z.array(
      z.object({
        SecurityGroupId: z.string(),
        SecurityGroupName: z.string(),
        VpcId: z.string(),
        Description: z.string().optional(),
      }),
    ),
  }),
});
const permissions = z.object({
  Permissions: z.object({
    Permission: z.array(
      z.object({
        Direction: z.string(),
        IpProtocol: z.string(),
        SourceCidrIp: z.string().optional(),
        Policy: z.string(),
        PortRange: z.string(),
        Priority: z.coerce.number(),
      }),
    ),
  }),
});
const getVpc = Effect.fn(function* (c: Client, id: string) {
  const r = yield* c.rpc("vpc", "DescribeVpcs", { RegionId: c.region, VpcId: id }, vpcs);
  const v = r.Vpcs.Vpc.find((item) => item.VpcId === id);
  if (v)
    return {
      vpcId: id,
      name: v.VpcName,
      region: c.region,
      status: v.Status,
      cidrBlock: v.CidrBlock,
      description: v.Description,
    };
});
const getGroup = Effect.fn(function* (c: Client, id: string) {
  const r = yield* c.rpc(
    "ecs",
    "DescribeSecurityGroups",
    { RegionId: c.region, SecurityGroupIds: JSON.stringify([id]) },
    groups,
  );
  const v = r.SecurityGroups.SecurityGroup.find((item) => item.SecurityGroupId === id);
  if (!v) return;
  const p = yield* c.rpc(
    "ecs",
    "DescribeSecurityGroupAttribute",
    { RegionId: c.region, SecurityGroupId: id },
    permissions,
  );
  const ingress: Rule[] = [];
  for (const rule of p.Permissions.Permission) {
    const ipProtocol = rule.IpProtocol.toLowerCase();
    if (
      rule.Direction === "ingress" &&
      rule.SourceCidrIp &&
      (ipProtocol === "tcp" ||
        ipProtocol === "udp" ||
        ipProtocol === "icmp" ||
        ipProtocol === "all")
    )
      ingress.push({
        ipProtocol,
        sourceCidrIp: rule.SourceCidrIp,
        policy: rule.Policy.toLowerCase() === "drop" ? "drop" : "accept",
        priority: rule.Priority,
        portRange: rule.PortRange,
      });
  }
  return {
    securityGroupId: id,
    vpcId: v.VpcId,
    name: v.SecurityGroupName,
    region: c.region,
    status: "Available",
    description: v.Description,
    ingress,
  };
});
/** What each of the three takes over, if it is to take over something. */
const adoptableVpc = Effect.fn(function* (c: Client, { adoptId, cidrBlock }: VpcProps) {
  if (!adoptId) return;
  const value = yield* optional(getVpc(c, adoptId));
  return value?.cidrBlock === cidrBlock
    ? value
    : yield* invalid("Adopted VPC must exist with the requested CIDR");
});
const adoptableSwitch = Effect.fn(function* (c: Client, props: VSwitchProps) {
  if (!props.adoptId) return;
  const value = yield* optional(getSwitch(c, props.adoptId));
  return value?.vpcId === props.vpcId &&
    value.cidrBlock === props.cidrBlock &&
    value.zoneId === props.zoneId
    ? value
    : yield* invalid("Adopted switch does not match VPC, CIDR and zone");
});
const adoptableGroup = Effect.fn(function* (c: Client, { adoptId, vpcId }: SecurityGroupProps) {
  if (!adoptId) return;
  const value = yield* optional(getGroup(c, adoptId));
  return value?.vpcId === vpcId
    ? value
    : yield* invalid("Adopted security group must belong to requested VPC");
});
export const vpcProvider = provider(Vpc, (client) => ({
  stables: ["vpcId", "region", "cidrBlock"],
  diff: ({ olds, news, output }) =>
    replacement({ client, olds, news, output }, ["cidrBlock", "adoptId"]),
  read: ({ olds, output }) =>
    Effect.gen(function* () {
      // A plan for something new works without credentials.
      if (!output && !olds.adoptId) return;
      const c = yield* client(output?.region ?? olds.region);
      if (output) return yield* optional(getVpc(c, output.vpcId));
      const found = yield* ifItFits(adoptableVpc(c, olds));
      return found && Unowned(found);
    }),
  reconcile: ({ news, id, instanceId, output }) =>
    Effect.gen(function* () {
      const c = yield* client(news.region);
      const fields = {
        RegionId: c.region,
        VpcName: yield* physical(id, instanceId, news.name),
        Description: news.description ?? "",
      };
      const known = output ?? (yield* adoptableVpc(c, news));
      if (!output) yield* approved("VPC", instanceId, "vpcId", known?.vpcId);
      const key =
        known?.vpcId ??
        (yield* c.rpc(
          "vpc",
          "CreateVpc",
          { ...fields, CidrBlock: news.cidrBlock, ClientToken: instanceId },
          z.object({ VpcId: z.string() }),
        )).VpcId;
      if (known) yield* c.rpc("vpc", "ModifyVpcAttribute", { ...fields, VpcId: key }, z.unknown());
      return yield* ready(getVpc(c, key));
    }),
  delete: ({ output, instanceId }) =>
    client(output.region).pipe(
      Effect.flatMap((c) =>
        destroy(
          c.rpc(
            "vpc",
            "DeleteVpc",
            { ...deletion(c, instanceId), VpcId: output.vpcId },
            z.unknown(),
          ),
          getVpc(c, output.vpcId),
        ),
      ),
    ),
}));
export const switchProvider = provider(VSwitch, (client) => ({
  stables: ["vSwitchId", "vpcId", "region", "zoneId", "cidrBlock"],
  diff: ({ olds, news, output }) =>
    replacement({ client, olds, news, output }, ["vpcId", "zoneId", "cidrBlock", "adoptId"]),
  read: ({ olds, output }) =>
    Effect.gen(function* () {
      // A plan for something new works without credentials.
      if (!output && !olds.adoptId) return;
      const c = yield* client(output?.region ?? olds.region);
      if (output) return yield* optional(getSwitch(c, output.vSwitchId));
      const found = yield* ifItFits(adoptableSwitch(c, olds));
      return found && Unowned(found);
    }),
  reconcile: ({ news, id, instanceId, output }) =>
    Effect.gen(function* () {
      const c = yield* client(news.region);
      const fields = {
        RegionId: c.region,
        VSwitchName: yield* physical(id, instanceId, news.name),
        Description: news.description ?? "",
      };
      const known = output ?? (yield* adoptableSwitch(c, news));
      if (!output) yield* approved("switch", instanceId, "vSwitchId", known?.vSwitchId);
      const key =
        known?.vSwitchId ??
        (yield* c.rpc(
          "vpc",
          "CreateVSwitch",
          {
            ...fields,
            CidrBlock: news.cidrBlock,
            ZoneId: news.zoneId,
            VpcId: news.vpcId,
            ClientToken: instanceId,
          },
          z.object({ VSwitchId: z.string() }),
        )).VSwitchId;
      if (known)
        yield* c.rpc("vpc", "ModifyVSwitchAttribute", { ...fields, VSwitchId: key }, z.unknown());
      return yield* ready(getSwitch(c, key));
    }),
  delete: ({ output }) =>
    client(output.region).pipe(
      Effect.flatMap((c) =>
        destroy(
          c.rpc(
            "vpc",
            "DeleteVSwitch",
            { RegionId: c.region, VSwitchId: output.vSwitchId },
            z.unknown(),
          ),
          getSwitch(c, output.vSwitchId),
        ),
      ),
    ),
}));
const fields = (r: Rule) => ({
  IpProtocol: r.ipProtocol,
  PortRange: r.portRange,
  SourceCidrIp: r.sourceCidrIp,
  Policy: r.policy ?? "accept",
  Priority: r.priority ?? 1,
});
const contains = (rules: Rule[], rule: Rule) =>
  rules.some((r) => JSON.stringify(fields(r)) === JSON.stringify(fields(rule)));
export const groupProvider = provider(SecurityGroup, (client) => ({
  stables: ["securityGroupId", "vpcId", "region"],
  diff: ({ olds, news, output }) =>
    replacement({ client, olds, news, output }, ["vpcId", "adoptId"]),
  read: ({ olds, output }) =>
    Effect.gen(function* () {
      // A plan for something new works without credentials.
      if (!output && !olds.adoptId) return;
      const c = yield* client(output?.region ?? olds.region);
      if (output) return yield* optional(getGroup(c, output.securityGroupId));
      const found = yield* ifItFits(adoptableGroup(c, olds));
      return found && Unowned(found);
    }),
  reconcile: ({ news, id, instanceId, output }) =>
    Effect.gen(function* () {
      const c = yield* client(news.region);
      const values = {
        RegionId: c.region,
        SecurityGroupName: yield* physical(id, instanceId, news.name),
        Description: news.description ?? "",
      };
      const known = output ?? (yield* adoptableGroup(c, news));
      if (!output)
        yield* approved("security group", instanceId, "securityGroupId", known?.securityGroupId);
      const key =
        known?.securityGroupId ??
        (yield* c.rpc(
          "ecs",
          "CreateSecurityGroup",
          { ...values, VpcId: news.vpcId, ClientToken: instanceId },
          z.object({ SecurityGroupId: z.string() }),
        )).SecurityGroupId;
      if (known)
        yield* c.rpc(
          "ecs",
          "ModifySecurityGroupAttribute",
          { ...values, SecurityGroupId: key },
          z.unknown(),
        );
      const current = yield* ready(getGroup(c, key));
      const desired = news.ingress ?? [];
      const target = { RegionId: c.region, SecurityGroupId: key };
      for (const r of current.ingress)
        if (!contains(desired, r))
          yield* c.rpc("ecs", "RevokeSecurityGroup", { ...target, ...fields(r) }, z.unknown());
      for (const r of desired)
        if (!contains(current.ingress, r))
          yield* c.rpc("ecs", "AuthorizeSecurityGroup", { ...target, ...fields(r) }, z.unknown());
      return yield* ready(getGroup(c, key));
    }),
  delete: ({ output, instanceId }) =>
    client(output.region).pipe(
      Effect.flatMap((c) =>
        destroy(
          c.rpc(
            "ecs",
            "DeleteSecurityGroup",
            { ...deletion(c, instanceId), SecurityGroupId: output.securityGroupId },
            z.unknown(),
          ),
          getGroup(c, output.securityGroupId),
        ),
      ),
    ),
}));
