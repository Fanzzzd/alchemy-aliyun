import { Unowned } from "alchemy/AdoptPolicy";
import { isResolved, type Diff } from "alchemy/Diff";
import { Resource } from "alchemy/Resource";
import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import { z } from "zod";
import { invalid, poll } from "../Errors.js";
import {
  approved,
  ifItFits,
  makingRoom,
  optional,
  physical,
  provider,
  replacement,
  sharing,
  stillThere,
} from "../Lifecycle.js";
import { isOwnedBy, ownedBy, tagged } from "../OwnerTag.js";
import { findInPages } from "../Pagination.js";
import type { Client } from "../Protocol/client.js";
import type { Params } from "../Protocol/common.js";
import { destroy, PAGE_SIZE, ready, whenFree, type Base } from "./api.js";
import { locateEip } from "./Eip.js";

export interface NatGatewayProps extends Base {
  vpcId: string;
  /** The switch that gives the gateway its private address. Changing it replaces the gateway. */
  vSwitchId: string;
  /**
   * `internet` connects the VPC to the internet through elastic IP addresses, and `intranet`
   * to other private networks. Changing it replaces the gateway. @default "internet"
   */
  networkType?: "internet" | "intranet";
  /**
   * How the addresses are bound. With `NAT` each one also takes a private address of the
   * switch, which an IPv4 gateway in the VPC needs. @default "MULTI_BINDED"
   */
  eipBindMode?: "MULTI_BINDED" | "NAT";
  /**
   * The elastic IP addresses to put on the gateway. One that is left out is taken off again,
   * and stays allocated. Those that somebody else put there are left alone.
   */
  allocationIds?: string[];
  /**
   * Let a deletion also remove the SNAT and DNAT entries that are still on the gateway, and
   * take off every address. Without it such a deletion fails. @default false
   */
  forceDelete?: boolean;
}
export interface NatGatewayAttributes {
  natGatewayId: string;
  vpcId: string;
  vSwitchId: string;
  region: string;
  name: string;
  description: string;
  status: string;
  networkType: string;
  eipBindMode: string;
  /** The table that a `VPC.SnatEntry` goes into. */
  snatTableId: string;
  /** The table for port forwarding. */
  forwardTableId?: string;
  /** The address of the gateway in its switch. */
  privateIpAddress?: string;
  /** The declared elastic IP addresses that are on the gateway. */
  allocationIds: string[];
  /** Their public IPv4 addresses, in the same order. */
  ipAddresses: string[];
}
/**
 * An enhanced NAT gateway, billed by use. Together with a `VPC.SnatEntry` it lets
 * everything in a switch reach the internet from fixed addresses:
 *
 * ```ts
 * const gateway = yield* Aliyun.VPC.NatGateway("Nat", {
 *   vpcId: vpc.vpcId,
 *   vSwitchId: vswitch.vSwitchId,
 *   allocationIds: [eip.allocationId],
 * });
 * yield* Aliyun.VPC.SnatEntry("Egress", {
 *   snatTableId: gateway.snatTableId,
 *   sourceVSwitchId: vswitch.vSwitchId,
 *   snatIps: [eip.ipAddress],
 * });
 * ```
 *
 * An address that an SNAT entry still uses cannot be taken off.
 *
 * Alibaba Cloud adds the route `0.0.0.0/0` to a new gateway for the internet to the system
 * route table of the VPC, unless the table has one. Switches on that table need no
 * `VPC.RouteEntry`. To manage this route in a stack, deploy its entry with `--adopt`.
 */
export type NatGateway = Resource<"Aliyun.VPC.NatGateway", NatGatewayProps, NatGatewayAttributes>;
export const NatGateway = Resource<NatGateway>("Aliyun.VPC.NatGateway");

const identityDefaults = { networkType: "internet" } satisfies Pick<NatGatewayProps, "networkType">;
const DEFAULT_BIND_MODE = "MULTI_BINDED";
const text = z
  .string()
  .nullish()
  .transform((value) => value ?? "");
const schema = z.object({
  TotalCount: z.number(),
  NatGateways: z.object({
    NatGateway: z.array(
      z.object({
        NatGatewayId: z.string(),
        VpcId: z.string(),
        Name: text,
        Description: text,
        Status: z.string(),
        NatType: text,
        NetworkType: text,
        EipBindMode: text,
        InstanceChargeType: text,
        SnatTableIds: z.object({ SnatTableId: z.array(z.string()) }),
        ForwardTableIds: z.object({ ForwardTableId: z.array(z.string()) }).nullish(),
        IpLists: z
          .object({ IpList: z.array(z.object({ AllocationId: text, IpAddress: text })) })
          .nullish(),
        NatGatewayPrivateInfo: z
          .object({ VswitchId: text, PrivateIpAddress: z.string().nullish() })
          .nullish(),
        Tags: tagged.nullish(),
      }),
    ),
  }),
});
type Row = z.infer<typeof schema>["NatGateways"]["NatGateway"][number];
const find = (c: Client, filter: Params, wanted: (row: Row) => boolean) =>
  findInPages(
    "DescribeNatGateways",
    PAGE_SIZE,
    (page) =>
      c.rpc("vpc", "DescribeNatGateways", { RegionId: c.region, ...filter, ...page }, schema),
    (page) => page.NatGateways.NatGateway,
    wanted,
  );
const rowOf = (c: Client, id: string) =>
  find(c, { NatGatewayId: id }, (row) => row.NatGatewayId === id);
const addressesOf = (row: Row) => row.IpLists?.IpList ?? [];
const attributesOf = (c: Client, row: Row, declared: readonly string[]): NatGatewayAttributes => {
  const bound = declared.flatMap(
    (id) => addressesOf(row).find((ip) => ip.AllocationId === id) ?? [],
  );
  return {
    natGatewayId: row.NatGatewayId,
    vpcId: row.VpcId,
    vSwitchId: row.NatGatewayPrivateInfo?.VswitchId ?? "",
    region: c.region,
    name: row.Name,
    description: row.Description,
    status: row.Status,
    networkType: row.NetworkType || identityDefaults.networkType,
    eipBindMode: row.EipBindMode || DEFAULT_BIND_MODE,
    snatTableId: row.SnatTableIds.SnatTableId[0] ?? "",
    forwardTableId: row.ForwardTableIds?.ForwardTableId[0],
    privateIpAddress: row.NatGatewayPrivateInfo?.PrivateIpAddress ?? undefined,
    allocationIds: bound.map((ip) => ip.AllocationId),
    ipAddresses: bound.map((ip) => ip.IpAddress),
  };
};
const get = (c: Client, id: string, declared: readonly string[]) =>
  rowOf(c, id).pipe(Effect.map((row) => row && attributesOf(c, row, declared)));

/** Wait for the gateway together with its tables, which others need. */
const complete = (c: Client, id: string, declared: readonly string[]) =>
  ready(
    get(c, id, declared).pipe(
      Effect.map((gateway) => (gateway?.snatTableId ? gateway : undefined)),
    ),
  );

const place = Effect.fn(function* (c: Client, natGatewayId: string, allocationId: string) {
  const eip = yield* locateEip(c, allocationId);
  if (!eip) return yield* invalid(`The EIP ${allocationId} does not exist`);
  if (eip.instanceId === natGatewayId) return;
  if (eip.instanceId)
    return yield* invalid(
      `The EIP ${allocationId} is on ${eip.instanceId}. Take it off before ${natGatewayId} can have it`,
    );
  yield* whenFree(
    c,
    c.rpc(
      "vpc",
      "AssociateEipAddress",
      {
        RegionId: c.region,
        AllocationId: allocationId,
        InstanceId: natGatewayId,
        InstanceType: "Nat",
        ClientToken: randomUUID(),
      },
      z.unknown(),
    ),
  );
  yield* poll(
    "EIP association",
    locateEip(c, allocationId),
    (now) => now?.instanceId === natGatewayId,
  );
});
/** Take an address off the gateway, unless it is gone or somewhere else by now. */
const takeOff = Effect.fn(function* (c: Client, natGatewayId: string, allocationId: string) {
  const located = locateEip(c, allocationId);
  if ((yield* located)?.instanceId !== natGatewayId) return;
  yield* optional(
    whenFree(
      c,
      c.rpc(
        "vpc",
        "UnassociateEipAddress",
        {
          RegionId: c.region,
          AllocationId: allocationId,
          InstanceId: natGatewayId,
          InstanceType: "Nat",
          ClientToken: randomUUID(),
        },
        z.unknown(),
      ),
    ),
  );
  yield* poll("EIP removal", located, (now) => now?.instanceId !== natGatewayId);
});
/** The addresses that this resource put on the gateway, also in an update that failed. */
const declaredBy = (olds?: { allocationIds?: string[] }, output?: { allocationIds: string[] }) => [
  ...new Set([...(olds?.allocationIds ?? []), ...(output?.allocationIds ?? [])]),
];
/** The gateway to take over, if there is to be one. */
const adoptable = Effect.fn(function* (c: Client, props: NatGatewayProps) {
  if (!props.adoptId) return;
  const row = yield* optional(rowOf(c, props.adoptId));
  const found = row && attributesOf(c, row, []);
  if (
    found?.vpcId !== props.vpcId ||
    found.vSwitchId !== props.vSwitchId ||
    found.networkType !== (props.networkType ?? identityDefaults.networkType)
  )
    return yield* invalid(
      "The adopted NAT gateway must exist with the requested VPC, switch and network type",
    );
  if (row?.InstanceChargeType === "PrePaid")
    return yield* invalid(
      `The NAT gateway ${props.adoptId} is a subscription, which cannot be deleted`,
    );
  return row;
});

export const natGatewayProvider = provider(NatGateway, (client) => ({
  stables: [
    "natGatewayId",
    "vpcId",
    "vSwitchId",
    "region",
    "networkType",
    "snatTableId",
    "forwardTableId",
    "privateIpAddress",
  ],
  diff: ({ olds, news, output }) =>
    Effect.gen(function* () {
      const change = { client, olds, news, output, identityDefaults };
      const diff: Diff | void = yield* replacement<NatGatewayProps>(change, [
        "vpcId",
        "vSwitchId",
        "networkType",
        "adoptId",
      ]);
      const bindMode: unknown = Reflect.get(news, "eipBindMode");
      // There is no way back from this mode.
      const reverts =
        isResolved(bindMode) &&
        (bindMode ?? DEFAULT_BIND_MODE) !== "NAT" &&
        (output?.eipBindMode ?? olds.eipBindMode) === "NAT";
      const next: Diff | void = reverts ? { action: "replace" } : diff;
      return next?.action === "replace" &&
        sharing("allocationIds", declaredBy(olds, output), Reflect.get(news, "allocationIds"))
        ? yield* makingRoom(next, change, [])
        : next;
    }),
  read: ({ olds, output, instanceId }) =>
    Effect.gen(function* () {
      const c = yield* client(output?.region ?? olds?.region);
      const declared = declaredBy(olds, output);
      if (output) return yield* optional(get(c, output.natGatewayId, declared));
      // A create that failed halfway leaves a gateway that state does not know yet.
      const own = yield* find(c, ownedBy(instanceId), isOwnedBy(instanceId));
      if (own) return yield* complete(c, own.NatGatewayId, declared);
      const row = olds && (yield* ifItFits(adoptable(c, olds)));
      return row && Unowned(attributesOf(c, row, declared));
    }),
  reconcile: ({ id, instanceId, olds, news, output }) =>
    Effect.gen(function* () {
      const c = yield* client(news.region);
      const name = yield* physical(id, instanceId, news.name);
      const eipBindMode = news.eipBindMode ?? DEFAULT_BIND_MODE;
      const wanted = [...new Set(news.allocationIds)];
      const networkType = news.networkType ?? identityDefaults.networkType;
      if (networkType === "intranet" && wanted.length)
        return yield* invalid("Only an internet NAT gateway takes elastic IP addresses");
      const own = output
        ? yield* stillThere(`NAT gateway ${output.natGatewayId}`, rowOf(c, output.natGatewayId))
        : yield* find(c, ownedBy(instanceId), isOwnedBy(instanceId));
      const adopted = own ? undefined : yield* adoptable(c, news);
      yield* approved("NAT gateway", instanceId, "natGatewayId", adopted?.NatGatewayId);
      const natGatewayId =
        (own ?? adopted)?.NatGatewayId ??
        (yield* whenFree(
          c,
          c.rpc(
            "vpc",
            "CreateNatGateway",
            {
              RegionId: c.region,
              VpcId: news.vpcId,
              VSwitchId: news.vSwitchId,
              Name: name,
              Description: news.description || undefined,
              NatType: "Enhanced",
              NetworkType: networkType,
              InstanceChargeType: "PostPaid",
              InternetChargeType: "PayByLcu",
              EipBindMode: networkType === "internet" ? eipBindMode : undefined,
              ...ownedBy(instanceId),
              // The same on every attempt of this request, and the tag finds its result later.
              ClientToken: randomUUID(),
            },
            z.object({ NatGatewayId: z.string() }),
          ),
        )).NatGatewayId;
      const settled = complete(c, natGatewayId, wanted);
      const live = yield* settled;
      const changes = {
        Name: live.name === name ? undefined : name,
        Description: live.description === (news.description ?? "") ? undefined : news.description,
        EipBindMode:
          networkType === "internet" && live.eipBindMode !== eipBindMode ? eipBindMode : undefined,
      };
      if (Object.values(changes).some((value) => value !== undefined)) {
        yield* whenFree(
          c,
          c.rpc(
            "vpc",
            "ModifyNatGatewayAttribute",
            { RegionId: c.region, NatGatewayId: natGatewayId, ...changes },
            z.unknown(),
          ),
        );
        yield* settled;
      }
      // The new ones come first, so that the gateway is never without an address.
      for (const allocationId of wanted) yield* place(c, natGatewayId, allocationId);
      for (const allocationId of declaredBy(olds, output))
        if (!wanted.includes(allocationId)) yield* takeOff(c, natGatewayId, allocationId);
      return yield* settled;
    }),
  delete: ({ olds, output }) =>
    Effect.gen(function* () {
      const c = yield* client(output.region);
      const { natGatewayId } = output;
      const row = yield* optional(rowOf(c, natGatewayId));
      if (!row) return;
      const force = olds.forceDelete === true;
      // Taking off every address by force also works while an entry uses it.
      if (!force)
        for (const allocationId of declaredBy(olds, output))
          yield* takeOff(c, natGatewayId, allocationId);
      yield* destroy(
        whenFree(
          c,
          c.rpc(
            "vpc",
            "DeleteNatGateway",
            {
              RegionId: c.region,
              NatGatewayId: natGatewayId,
              Force: force ? true : undefined,
            },
            z.unknown(),
          ),
        ),
        rowOf(c, natGatewayId),
      );
    }),
}));
