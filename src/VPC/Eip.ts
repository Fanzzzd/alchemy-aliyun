import { Unowned } from "alchemy/AdoptPolicy";
import { Resource } from "alchemy/Resource";
import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import { z } from "zod";
import { invalid, poll } from "../Errors.js";
import {
  approved,
  ifItFits,
  optional,
  physical,
  provider,
  replacement,
  stillThere,
} from "../Lifecycle.js";
import { isOwnedBy, ownedBy, tagged } from "../OwnerTag.js";
import { findInPages } from "../Pagination.js";
import type { Client } from "../Protocol/client.js";
import type { Params } from "../Protocol/common.js";
import { destroy, PAGE_SIZE, ready, type Base } from "./api.js";

export interface EipProps extends Base {
  /** The peak bandwidth in Mbit/s, from 1 to 500, or to 200 when traffic is billed. @default 5 */
  bandwidth?: number;
  /**
   * Whether the bill is for the peak bandwidth, or for the traffic that leaves Alibaba
   * Cloud. Changing it replaces the address. @default "PayByBandwidth"
   */
  internetChargeType?: "PayByBandwidth" | "PayByTraffic";
  /** The line of the address, such as `BGP_PRO`. Changing it replaces the address. @default "BGP" */
  isp?: string;
}
export interface EipAttributes {
  allocationId: string;
  /** The public IPv4 address. */
  ipAddress: string;
  region: string;
  name: string;
  description: string;
  bandwidth: number;
  internetChargeType: string;
  isp: string;
}
/**
 * An elastic IP address, billed by use. Put it on a gateway with the `allocationIds` of a
 * `VPC.NatGateway`:
 *
 * ```ts
 * const eip = yield* Aliyun.VPC.Eip("Egress", { internetChargeType: "PayByTraffic" });
 * ```
 *
 * An address on something else is not taken off it: deleting the resource then fails.
 */
export type Eip = Resource<"Aliyun.VPC.Eip", EipProps, EipAttributes>;
export const Eip = Resource<Eip>("Aliyun.VPC.Eip");

const identityDefaults = {
  internetChargeType: "PayByBandwidth",
  isp: "BGP",
} satisfies Pick<EipProps, "internetChargeType" | "isp">;
const text = z
  .string()
  .nullish()
  .transform((value) => value ?? "");
const schema = z.object({
  TotalCount: z.number(),
  EipAddresses: z.object({
    EipAddress: z.array(
      z.object({
        AllocationId: z.string(),
        IpAddress: z.string(),
        Name: text,
        Description: text,
        Status: z.string(),
        Bandwidth: z.coerce.number(),
        InternetChargeType: z.string(),
        ISP: text,
        ChargeType: text,
        InstanceId: text,
        ServiceManaged: z.coerce.number().nullish(),
        Tags: tagged.nullish(),
      }),
    ),
  }),
});
type Row = z.infer<typeof schema>["EipAddresses"]["EipAddress"][number];
const find = (c: Client, filter: Params, wanted: (row: Row) => boolean) =>
  findInPages(
    "DescribeEipAddresses",
    PAGE_SIZE,
    (page) =>
      c.rpc("vpc", "DescribeEipAddresses", { RegionId: c.region, ...filter, ...page }, schema),
    (page) => page.EipAddresses.EipAddress,
    wanted,
  );
const rowOf = (c: Client, id: string) =>
  find(c, { AllocationId: id }, (row) => row.AllocationId === id);
const attributesOf = (c: Client, row: Row): EipAttributes => ({
  allocationId: row.AllocationId,
  ipAddress: row.IpAddress,
  region: c.region,
  name: row.Name,
  description: row.Description,
  bandwidth: row.Bandwidth,
  internetChargeType: row.InternetChargeType,
  isp: row.ISP || identityDefaults.isp,
});
/** States that last. In every other one the address is on its way to one of them. */
const SETTLED = ["Available", "InUse"];
/** Wait until an address is there and nothing changes it. */
const settled = (c: Client, id: string) =>
  ready(
    rowOf(c, id).pipe(
      Effect.map((row) => row && { status: row.Status, live: attributesOf(c, row) }),
    ),
    SETTLED,
  ).pipe(Effect.map(({ live }) => live));

/** What an address is on, once no change to it is under way. Nothing if there is no such address. */
export const locateEip = (c: Client, allocationId: string) =>
  poll(
    "EIP change",
    optional(rowOf(c, allocationId)),
    (row) => !row || SETTLED.includes(row.Status),
  ).pipe(Effect.map((row) => row && { instanceId: row.InstanceId || undefined }));

/** The address to take over, if there is to be one. */
const adoptable = Effect.fn(function* (c: Client, props: EipProps) {
  const { adoptId } = props;
  if (!adoptId) return;
  const row = yield* optional(rowOf(c, adoptId));
  if (!row) return yield* invalid(`The EIP ${adoptId} to adopt does not exist`);
  if (row.ServiceManaged === 1)
    return yield* invalid(`The EIP ${adoptId} belongs to another service`);
  if (row.ChargeType === "PrePaid")
    return yield* invalid(`The EIP ${adoptId} is a subscription, which cannot be released`);
  const { internetChargeType, isp } = attributesOf(c, row);
  if (
    internetChargeType !== (props.internetChargeType ?? identityDefaults.internetChargeType) ||
    isp !== (props.isp?.trim() || identityDefaults.isp)
  )
    return yield* invalid(
      `The EIP ${adoptId} has the internetChargeType ${internetChargeType} and the isp ${isp}, which cannot change`,
    );
  return row;
});

export const eipProvider = provider(Eip, (client) => ({
  stables: ["allocationId", "ipAddress", "region", "internetChargeType", "isp"],
  diff: ({ olds, news, output }) =>
    replacement<EipProps>({ client, olds, news, output, identityDefaults }, [
      "internetChargeType",
      "isp",
      "adoptId",
    ]),
  read: ({ olds, output, instanceId }) =>
    Effect.gen(function* () {
      const c = yield* client(output?.region ?? olds?.region);
      if (output) {
        const live = yield* optional(rowOf(c, output.allocationId));
        return live && attributesOf(c, live);
      }
      // A create that failed halfway leaves an address that state does not know yet.
      const own = yield* find(c, ownedBy(instanceId), isOwnedBy(instanceId));
      if (own) return attributesOf(c, own);
      const row = yield* ifItFits(adoptable(c, olds ?? {}));
      return row && Unowned(attributesOf(c, row));
    }),
  reconcile: ({ id, instanceId, news = {}, output }) =>
    Effect.gen(function* () {
      const { bandwidth = 5, description = "" } = news;
      const internetChargeType = news.internetChargeType ?? identityDefaults.internetChargeType;
      const most = internetChargeType === "PayByTraffic" ? 200 : 500;
      if (!Number.isInteger(bandwidth) || bandwidth < 1 || bandwidth > most)
        return yield* invalid(`The bandwidth of an EIP is a whole number from 1 to ${most} Mbit/s`);
      const c = yield* client(news.region);
      const name = yield* physical(id, instanceId, news.name);
      const own = output
        ? yield* stillThere(`EIP ${output.allocationId}`, rowOf(c, output.allocationId))
        : yield* find(c, ownedBy(instanceId), isOwnedBy(instanceId));
      const adopted = own ? undefined : yield* adoptable(c, news);
      yield* approved("EIP", instanceId, "allocationId", adopted?.AllocationId);
      const allocationId =
        (own ?? adopted)?.AllocationId ??
        (yield* c.rpc(
          "vpc",
          "AllocateEipAddress",
          {
            RegionId: c.region,
            Name: name,
            Description: description || undefined,
            Bandwidth: bandwidth,
            // Nobody can release a subscription before its end.
            InstanceChargeType: "PostPaid",
            InternetChargeType: internetChargeType,
            ISP: news.isp?.trim() || identityDefaults.isp,
            ...ownedBy(instanceId),
            // The same on every attempt of this request, and the tag finds its result later.
            ClientToken: randomUUID(),
          },
          z.object({ AllocationId: z.string() }),
        )).AllocationId;
      const live = yield* settled(c, allocationId);
      if (live.name === name && live.description === description && live.bandwidth === bandwidth)
        return live;
      yield* c.rpc(
        "vpc",
        "ModifyEipAddressAttribute",
        {
          RegionId: c.region,
          AllocationId: allocationId,
          Name: name,
          Description: description,
          Bandwidth: bandwidth,
        },
        z.unknown(),
      );
      return yield* settled(c, allocationId);
    }),
  delete: ({ output }) =>
    Effect.gen(function* () {
      const c = yield* client(output.region);
      const { allocationId } = output;
      const eip = yield* locateEip(c, allocationId);
      if (!eip) return;
      if (eip.instanceId)
        return yield* invalid(
          `The EIP ${allocationId} is still on ${eip.instanceId}. Take it off before you delete it`,
        );
      yield* destroy(
        c.rpc(
          "vpc",
          "ReleaseEipAddress",
          { RegionId: c.region, AllocationId: allocationId },
          z.unknown(),
        ),
        rowOf(c, allocationId),
      );
    }),
}));
