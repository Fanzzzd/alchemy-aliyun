import { Resource } from "alchemy/Resource";
import { Unowned } from "alchemy/AdoptPolicy";
import { Effect } from "effect";
import { z } from "zod";
import { physical, provider, optional, replacement } from "../Lifecycle.js";
import { invalid, poll } from "../Errors.js";
import type { Client } from "../Protocol/client.js";
import type { AliyunRegion } from "../Region.js";
import { sha256 } from "../Protocol/common.js";

interface Base {
  region?: AliyunRegion;
  name?: string;
  description?: string;
  adoptId?: string;
}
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
export type Vpc = Resource<"Aliyun.VPC.Vpc", VpcProps, Network<VpcProps> & { vpcId: string }>;
export type VSwitch = Resource<
  "Aliyun.VPC.VSwitch",
  VSwitchProps,
  Network<VSwitchProps> & { vSwitchId: string }
>;
export type SecurityGroup = Resource<
  "Aliyun.VPC.SecurityGroup",
  SecurityGroupProps,
  Network<SecurityGroupProps> & { securityGroupId: string }
>;
export const Vpc = Resource<Vpc>("Aliyun.VPC.Vpc");
export const VSwitch = Resource<VSwitch>("Aliyun.VPC.VSwitch");
export const SecurityGroup = Resource<SecurityGroup>("Aliyun.VPC.SecurityGroup");

const base = {
  VpcId: z.string(),
  Description: z.string().optional(),
  Status: z.string(),
  CidrBlock: z.string(),
};
const vpcs = z.object({
  Vpcs: z.object({ Vpc: z.array(z.object({ ...base, VpcName: z.string() })) }),
});
const switches = z.object({
  VSwitches: z.object({
    VSwitch: z.array(
      z.object({
        ...base,
        VSwitchName: z.string(),
        VSwitchId: z.string(),
        ZoneId: z.string(),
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
const getSwitch = Effect.fn(function* (c: Client, id: string) {
  const r = yield* c.rpc(
    "vpc",
    "DescribeVSwitches",
    { RegionId: c.region, VSwitchId: id },
    switches,
  );
  const v = r.VSwitches.VSwitch.find((item) => item.VSwitchId === id);
  if (v)
    return {
      vSwitchId: id,
      vpcId: v.VpcId,
      zoneId: v.ZoneId,
      name: v.VSwitchName,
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
const ready = <A extends { status: string }, E>(read: Effect.Effect<A | undefined, E>) =>
  poll("Network provisioning", optional(read), (v) => v?.status === "Available").pipe(
    Effect.flatMap((v) =>
      v ? Effect.succeed(v) : Effect.fail(invalid("Missing network resource")),
    ),
  );
/** What every deletion says. Repeating one is safe while the token is the same. */
const deletion = (c: Client, instanceId: string) => ({
  RegionId: c.region,
  ClientToken: sha256("delete" + instanceId),
});
/** Delete a network resource, and wait until it is gone. */
const destroy = <A, E1, E2>(
  remove: Effect.Effect<unknown, E1>,
  read: Effect.Effect<A | undefined, E2>,
) =>
  optional(remove).pipe(
    Effect.andThen(poll("Network deletion", optional(read), (v) => !v)),
    Effect.asVoid,
  );
export const vpcProvider = provider(Vpc, (client) => ({
  stables: ["vpcId", "region", "cidrBlock"],
  diff: ({ olds, news, output }) =>
    replacement({ client, olds, news, output }, ["cidrBlock", "adoptId"]),
  read: ({ olds, output }) =>
    Effect.gen(function* () {
      const id = output?.vpcId ?? olds.adoptId;
      if (!id) return;
      const value = yield* optional(getVpc(yield* client(output?.region ?? olds.region), id));
      if (!output && (!value || value.cidrBlock !== olds.cidrBlock))
        return yield* invalid("Adopted VPC must exist with the requested CIDR");
      return value && !output ? Unowned(value) : value;
    }),
  reconcile: ({ news, id, instanceId, output }) =>
    Effect.gen(function* () {
      const c = yield* client(news.region);
      const fields = {
        RegionId: c.region,
        VpcName: yield* physical(id, instanceId, news.name),
        Description: news.description ?? "",
      };
      const key =
        output?.vpcId ??
        (yield* c.rpc(
          "vpc",
          "CreateVpc",
          { ...fields, CidrBlock: news.cidrBlock, ClientToken: instanceId },
          z.object({ VpcId: z.string() }),
        )).VpcId;
      if (output) yield* c.rpc("vpc", "ModifyVpcAttribute", { ...fields, VpcId: key }, z.unknown());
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
      const id = output?.vSwitchId ?? olds.adoptId;
      if (!id) return;
      const value = yield* optional(getSwitch(yield* client(output?.region ?? olds.region), id));
      if (
        !output &&
        (!value ||
          value.vpcId !== olds.vpcId ||
          value.cidrBlock !== olds.cidrBlock ||
          value.zoneId !== olds.zoneId)
      )
        return yield* invalid("Adopted switch does not match VPC, CIDR and zone");
      return value && !output ? Unowned(value) : value;
    }),
  reconcile: ({ news, id, instanceId, output }) =>
    Effect.gen(function* () {
      const c = yield* client(news.region);
      const fields = {
        RegionId: c.region,
        VSwitchName: yield* physical(id, instanceId, news.name),
        Description: news.description ?? "",
      };
      const key =
        output?.vSwitchId ??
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
      if (output)
        yield* c.rpc("vpc", "ModifyVSwitchAttribute", { ...fields, VSwitchId: key }, z.unknown());
      return yield* ready(getSwitch(c, key));
    }),
  delete: ({ output, instanceId }) =>
    client(output.region).pipe(
      Effect.flatMap((c) =>
        destroy(
          c.rpc(
            "vpc",
            "DeleteVSwitch",
            { ...deletion(c, instanceId), VSwitchId: output.vSwitchId },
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
      const id = output?.securityGroupId ?? olds.adoptId;
      if (!id) return;
      const value = yield* optional(getGroup(yield* client(output?.region ?? olds.region), id));
      if (!output && value?.vpcId !== olds.vpcId)
        return yield* invalid("Adopted security group must belong to requested VPC");
      return value && !output ? Unowned(value) : value;
    }),
  reconcile: ({ news, id, instanceId, output }) =>
    Effect.gen(function* () {
      const c = yield* client(news.region);
      const values = {
        RegionId: c.region,
        SecurityGroupName: yield* physical(id, instanceId, news.name),
        Description: news.description ?? "",
      };
      const key =
        output?.securityGroupId ??
        (yield* c.rpc(
          "ecs",
          "CreateSecurityGroup",
          { ...values, VpcId: news.vpcId, ClientToken: instanceId },
          z.object({ SecurityGroupId: z.string() }),
        )).SecurityGroupId;
      if (output)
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
