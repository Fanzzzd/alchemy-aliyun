import { Unowned } from "alchemy/AdoptPolicy";
import type { Diff } from "alchemy/Diff";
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
import { destroy, getSwitch, oneAtATime, PAGE_SIZE, ready, whenFree, type Base } from "./api.js";

export interface RouteTableProps extends Base {
  /** Changing it replaces the table. */
  vpcId: string;
  /**
   * The switches that use this table in place of the system table of the VPC. One that is
   * left out goes back to the system table. Those that somebody else put there stay. A
   * switch can be on one custom table only. To move it, take it off the first table in one
   * deployment and put it on the second in the next.
   */
  vSwitchIds?: string[];
}
export interface RouteTableAttributes {
  routeTableId: string;
  vpcId: string;
  region: string;
  name: string;
  description: string;
  status: string;
  /** The declared switches that use the table. */
  vSwitchIds: string[];
}
/**
 * A custom route table for some switches of a VPC. Its routes are `VPC.RouteEntry`s:
 *
 * ```ts
 * const table = yield* Aliyun.VPC.RouteTable("Private", {
 *   vpcId: vpc.vpcId,
 *   vSwitchIds: [vswitch.vSwitchId],
 * });
 * yield* Aliyun.VPC.RouteEntry("Internet", {
 *   routeTableId: table.routeTableId,
 *   destinationCidrBlock: "0.0.0.0/0",
 *   nextHopType: "NatGateway",
 *   nextHopId: gateway.natGatewayId,
 * });
 * ```
 */
export type RouteTable = Resource<"Aliyun.VPC.RouteTable", RouteTableProps, RouteTableAttributes>;
export const RouteTable = Resource<RouteTable>("Aliyun.VPC.RouteTable");

const text = z
  .string()
  .nullish()
  .transform((value) => value ?? "");
const schema = z.object({
  TotalCount: z.number(),
  RouterTableList: z.object({
    RouterTableListType: z.array(
      z.object({
        RouteTableId: z.string(),
        VpcId: z.string(),
        RouteTableName: text,
        Description: text,
        RouteTableType: text,
        Status: z.string(),
        VSwitchIds: z.object({ VSwitchId: z.array(z.string()) }).nullish(),
        Tags: tagged.nullish(),
      }),
    ),
  }),
});
type Row = z.infer<typeof schema>["RouterTableList"]["RouterTableListType"][number];
const find = (c: Client, filter: Params, wanted: (row: Row) => boolean) =>
  findInPages(
    "DescribeRouteTableList",
    PAGE_SIZE,
    (page) =>
      c.rpc("vpc", "DescribeRouteTableList", { RegionId: c.region, ...filter, ...page }, schema),
    (page) => page.RouterTableList.RouterTableListType,
    wanted,
  );
const rowOf = (c: Client, id: string) =>
  find(c, { RouteTableId: id }, (row) => row.RouteTableId === id);
const switchesOf = (row: Row) => row.VSwitchIds?.VSwitchId ?? [];
const attributesOf = (c: Client, row: Row, declared: readonly string[]): RouteTableAttributes => ({
  routeTableId: row.RouteTableId,
  vpcId: row.VpcId,
  region: c.region,
  name: row.RouteTableName,
  description: row.Description,
  status: row.Status,
  vSwitchIds: declared.filter((id) => switchesOf(row).includes(id)),
});
const get = (c: Client, id: string, declared: readonly string[]) =>
  rowOf(c, id).pipe(Effect.map((row) => row && attributesOf(c, row, declared)));

/** Make a switch use the table, or the system table again. */
const change = Effect.fn(function* (
  c: Client,
  action: "AssociateRouteTable" | "UnassociateRouteTable",
  routeTableId: string,
  vSwitchId: string,
) {
  const target = { RegionId: c.region, RouteTableId: routeTableId, VSwitchId: vSwitchId };
  const token = { ...target, ClientToken: randomUUID() };
  yield* whenFree(
    c,
    action === "AssociateRouteTable"
      ? c.rpc("vpc", "AssociateRouteTable", token, z.unknown())
      : optional(c.rpc("vpc", "UnassociateRouteTable", token, z.unknown())),
  );
  const wanted = action === "AssociateRouteTable";
  yield* poll(
    "Route table association",
    optional(rowOf(c, routeTableId)),
    (row) =>
      row === undefined ||
      (row.Status === "Available" && switchesOf(row).includes(vSwitchId) === wanted),
  );
  // The next change is refused while the switch still applies this one.
  yield* poll(
    "Switch update",
    optional(getSwitch(c, vSwitchId)),
    (vswitch) => !vswitch || vswitch.status === "Available",
  );
});
/** The switches that this resource gave the table, also in an update that failed. */
const declaredBy = (olds?: { vSwitchIds?: string[] }, output?: { vSwitchIds: string[] }) => [
  ...new Set([...(olds?.vSwitchIds ?? []), ...(output?.vSwitchIds ?? [])]),
];
const takeOff = Effect.fn(function* (c: Client, routeTableId: string, vSwitchIds: string[]) {
  for (const vSwitchId of vSwitchIds) {
    const row = yield* optional(rowOf(c, routeTableId));
    if (row && switchesOf(row).includes(vSwitchId))
      yield* change(c, "UnassociateRouteTable", routeTableId, vSwitchId);
  }
});
/** The table to take over, if there is to be one. */
const adoptable = Effect.fn(function* (c: Client, { adoptId, vpcId }: RouteTableProps) {
  if (!adoptId) return;
  const row = yield* optional(rowOf(c, adoptId));
  if (row?.VpcId !== vpcId)
    return yield* invalid("The adopted route table must exist in the requested VPC");
  if (row.RouteTableType === "System")
    return yield* invalid(
      `${adoptId} is the system route table of its VPC, which cannot be deleted`,
    );
  return row;
});

export const routeTableProvider = provider(RouteTable, (client) => {
  const turn = oneAtATime();
  return {
    stables: ["routeTableId", "vpcId", "region"],
    diff: ({ olds, news, output }) =>
      Effect.gen(function* () {
        const change = { client, olds, news, output };
        const diff: Diff | void = yield* replacement<RouteTableProps>(change, ["vpcId", "adoptId"]);
        return diff?.action === "replace" &&
          sharing("vSwitchIds", declaredBy(olds, output), Reflect.get(news, "vSwitchIds"))
          ? yield* makingRoom(diff, change, [])
          : diff;
      }),
    read: ({ olds, output, instanceId }) =>
      Effect.gen(function* () {
        const c = yield* client(output?.region ?? olds?.region);
        const declared = declaredBy(olds, output);
        if (output) return yield* optional(get(c, output.routeTableId, declared));
        // A create that failed halfway leaves a table that state does not know yet.
        const own = yield* find(c, ownedBy(instanceId), isOwnedBy(instanceId));
        if (own) return attributesOf(c, own, declared);
        const row = olds && (yield* ifItFits(adoptable(c, olds)));
        return row && Unowned(attributesOf(c, row, declared));
      }),
    reconcile: ({ id, instanceId, olds, news, output }) =>
      Effect.gen(function* () {
        const c = yield* client(news.region);
        const name = yield* physical(id, instanceId, news.name);
        const wanted = [...new Set(news.vSwitchIds)];
        const own = output
          ? yield* stillThere(`route table ${output.routeTableId}`, rowOf(c, output.routeTableId))
          : yield* find(c, ownedBy(instanceId), isOwnedBy(instanceId));
        const adopted = own ? undefined : yield* adoptable(c, news);
        yield* approved("route table", instanceId, "routeTableId", adopted?.RouteTableId);
        const routeTableId =
          (own ?? adopted)?.RouteTableId ??
          (yield* whenFree(
            c,
            c.rpc(
              "vpc",
              "CreateRouteTable",
              {
                RegionId: c.region,
                VpcId: news.vpcId,
                RouteTableName: name,
                Description: news.description || undefined,
                AssociateType: "VSwitch",
                ...ownedBy(instanceId),
                // The same on every attempt of this request, and the tag finds its result later.
                ClientToken: randomUUID(),
              },
              z.object({ RouteTableId: z.string() }),
            ),
          )).RouteTableId;
        const settled = ready(get(c, routeTableId, wanted));
        const live = yield* settled;
        const changes = {
          RouteTableName: live.name === name ? undefined : name,
          Description: live.description === (news.description ?? "") ? undefined : news.description,
        };
        if (changes.RouteTableName !== undefined || changes.Description !== undefined)
          yield* whenFree(
            c,
            c.rpc(
              "vpc",
              "ModifyRouteTableAttributes",
              { RegionId: c.region, RouteTableId: routeTableId, ...changes },
              z.unknown(),
            ),
          );
        yield* takeOff(
          c,
          routeTableId,
          declaredBy(olds, output).filter((vSwitchId) => !wanted.includes(vSwitchId)),
        );
        const current = yield* settled;
        for (const vSwitchId of wanted)
          if (!current.vSwitchIds.includes(vSwitchId))
            yield* change(c, "AssociateRouteTable", routeTableId, vSwitchId);
        return yield* settled;
      }).pipe(turn),
    delete: ({ olds, output }) =>
      Effect.gen(function* () {
        const c = yield* client(output.region);
        const { routeTableId } = output;
        yield* takeOff(c, routeTableId, declaredBy(olds, output));
        yield* destroy(
          whenFree(
            c,
            c.rpc(
              "vpc",
              "DeleteRouteTable",
              { RegionId: c.region, RouteTableId: routeTableId },
              z.unknown(),
            ),
          ),
          rowOf(c, routeTableId),
        );
      }).pipe(turn),
  };
});
