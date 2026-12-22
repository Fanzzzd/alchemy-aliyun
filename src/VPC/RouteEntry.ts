import { unownedUnlessPrevious } from "alchemy/AdoptPolicy";
import { Resource } from "alchemy/Resource";
import { randomUUID } from "node:crypto";
import { Effect } from "effect";
import { z } from "zod";
import { invalid } from "../Errors.js";
import {
  approved,
  makingRoom,
  optional,
  physical,
  provider,
  replacement,
  stillThere,
} from "../Lifecycle.js";
import { findByToken } from "../Pagination.js";
import type { Client } from "../Protocol/client.js";
import type { Params } from "../Protocol/common.js";
import type { AliyunRegion } from "../Region.js";
import { destroy, oneAtATime, ready, whenFree } from "./api.js";

export interface RouteEntryProps {
  region?: AliyunRegion;
  name?: string;
  description?: string;
  /** The `routeTableId` of a `VPC.RouteTable`, or a system table. Changing it replaces the route. */
  routeTableId: string;
  /** The addresses that the route is for, such as `0.0.0.0/0`. Changing it replaces the route. */
  destinationCidrBlock: string;
  /** What `nextHopId` is. Changing it replaces the route. */
  nextHopType:
    | "NatGateway"
    | "Instance"
    | "NetworkInterface"
    | "HaVip"
    | "RouterInterface"
    | "VpnGateway"
    | "VpcPeer"
    | "Attachment"
    | "Ipv4Gateway"
    | "IPv6Gateway"
    | "Ecr"
    | "GatewayEndpoint"
    | "GatewayLoadBalancerEndpoint"
    | "RouteTargetGroup";
  /** Where the traffic goes, such as the `natGatewayId` of a `VPC.NatGateway`. */
  nextHopId: string;
}
export interface RouteEntryAttributes {
  routeEntryId: string;
  routeTableId: string;
  destinationCidrBlock: string;
  nextHopType: string;
  nextHopId: string;
  name: string;
  description: string;
  region: string;
  status: string;
}
/**
 * A route of a VPC. A table has one route for every range of addresses. The routes that
 * Alibaba Cloud manages itself are never taken over. The route `0.0.0.0/0` that a new
 * `VPC.NatGateway` adds to the system table is not one of them, and needs `--adopt`.
 */
export type RouteEntry = Resource<"Aliyun.VPC.RouteEntry", RouteEntryProps, RouteEntryAttributes>;
export const RouteEntry = Resource<RouteEntry>("Aliyun.VPC.RouteEntry");

const text = z
  .string()
  .nullish()
  .transform((value) => value ?? "");
const schema = z.object({
  NextToken: z.string().nullish(),
  RouteEntrys: z.object({
    RouteEntry: z.array(
      z.object({
        RouteEntryId: z.string(),
        RouteTableId: z.string(),
        DestinationCidrBlock: z.string(),
        RouteEntryName: text,
        Description: text,
        Type: z.string(),
        Status: z.string(),
        NextHops: z
          .object({ NextHop: z.array(z.object({ NextHopType: text, NextHopId: text })) })
          .nullish(),
      }),
    ),
  }),
});
type Row = z.infer<typeof schema>["RouteEntrys"]["RouteEntry"][number];
/** Most routes this list puts on a page. */
const MAX_RESULT = 100;
const find = Effect.fn(function* (
  c: Client,
  routeTableId: string,
  filter: Params,
  wanted: (row: Row) => boolean,
) {
  const row = yield* findByToken(
    "DescribeRouteEntryList",
    (NextToken) =>
      c.rpc(
        "vpc",
        "DescribeRouteEntryList",
        {
          RegionId: c.region,
          RouteTableId: routeTableId,
          ...filter,
          MaxResult: MAX_RESULT,
          NextToken,
        },
        schema,
      ),
    (page) => page.RouteEntrys.RouteEntry,
    wanted,
  );
  if (!row) return;
  const hops = row.NextHops?.NextHop ?? [];
  return {
    routeEntryId: row.RouteEntryId,
    routeTableId: row.RouteTableId,
    destinationCidrBlock: row.DestinationCidrBlock,
    nextHopType: hops[0]?.NextHopType ?? "",
    nextHopId: hops.map((hop) => hop.NextHopId).join(),
    name: row.RouteEntryName,
    description: row.Description,
    region: c.region,
    status: row.Status,
    custom: row.Type === "Custom",
  };
});
type Live = Effect.Success<ReturnType<typeof find>>;
const attributesOf = (live: NonNullable<Live>): RouteEntryAttributes => {
  const { custom: _custom, ...attributes } = live;
  return attributes;
};
const get = (c: Client, routeTableId: string, id: string) =>
  find(c, routeTableId, { RouteEntryId: id }, (row) => row.RouteEntryId === id);
/** The route for the same addresses. A table does not take a second one. */
const occupying = (c: Client, { routeTableId, destinationCidrBlock }: RouteEntryProps) =>
  optional(
    find(
      c,
      routeTableId,
      { DestinationCidrBlock: destinationCidrBlock },
      (row) => row.DestinationCidrBlock === destinationCidrBlock,
    ),
  );
/** Whether a route that this resource did not make can be its own from now on. */
const usable = (live: NonNullable<Live>, wanted: RouteEntryProps) => {
  const route = `The route to ${live.destinationCidrBlock} in ${live.routeTableId}`;
  if (!live.custom) return invalid(`${route} belongs to Alibaba Cloud`);
  if (live.nextHopType !== wanted.nextHopType || live.nextHopId !== wanted.nextHopId)
    return invalid(
      `${route} already goes to ${live.nextHopId || live.nextHopType} and not to ${wanted.nextHopId}`,
    );
};

export const routeEntryProvider = provider(RouteEntry, (client) => {
  const turn = oneAtATime();
  return {
    stables: [
      "routeEntryId",
      "routeTableId",
      "destinationCidrBlock",
      "nextHopType",
      "nextHopId",
      "region",
    ],
    diff: ({ olds, news, output }) =>
      replacement<RouteEntryProps>({ client, olds, news, output }, [
        "routeTableId",
        "destinationCidrBlock",
        "nextHopType",
        "nextHopId",
      ]).pipe(
        Effect.flatMap((diff) =>
          makingRoom(diff, { client, olds, news, output }, [
            "routeTableId",
            "destinationCidrBlock",
          ]),
        ),
      ),
    read: ({ id, instanceId, olds, output, previous }) =>
      Effect.gen(function* () {
        const c = yield* client(output?.region ?? olds?.region);
        if (output) {
          const live = yield* optional(get(c, output.routeTableId, output.routeEntryId));
          return live && attributesOf(live);
        }
        if (!olds?.routeTableId || !olds.destinationCidrBlock) return;
        const live = yield* occupying(c, olds);
        if (!live) return;
        const found = attributesOf(live);
        if (previous?.routeEntryId === found.routeEntryId) return found;
        // The reconciliation says why.
        if (usable(live, olds)) return;
        // A generated name is unique, so a route that has it comes from this resource.
        return !olds.name && found.name === (yield* physical(id, instanceId))
          ? found
          : unownedUnlessPrevious(found, previous, "routeEntryId");
      }),
    reconcile: ({ id, instanceId, news, output }) =>
      Effect.gen(function* () {
        const c = yield* client(news.region);
        const { routeTableId, destinationCidrBlock, nextHopType, nextHopId } = news;
        const name = yield* physical(id, instanceId, news.name);
        const known = output
          ? yield* stillThere(
              `route ${output.routeEntryId}`,
              get(c, routeTableId, output.routeEntryId),
            )
          : yield* occupying(c, news);
        const problem = known && usable(known, news);
        if (problem) return yield* problem;
        // A generated name is unique, so a route that has it comes from this resource.
        if (known && !output && (news.name || known.name !== name))
          yield* approved("route", instanceId, "routeEntryId", known.routeEntryId);
        const routeEntryId =
          known?.routeEntryId ??
          (yield* whenFree(
            c,
            c.rpc(
              "vpc",
              "CreateRouteEntry",
              {
                RegionId: c.region,
                RouteTableId: routeTableId,
                DestinationCidrBlock: destinationCidrBlock,
                NextHopType: nextHopType,
                NextHopId: nextHopId,
                RouteEntryName: name,
                Description: news.description || undefined,
                ClientToken: randomUUID(),
              },
              z.object({ RouteEntryId: z.string() }),
            ),
          )).RouteEntryId;
        const settled = ready(get(c, routeTableId, routeEntryId)).pipe(Effect.map(attributesOf));
        const live = yield* settled;
        const changes = {
          RouteEntryName: live.name === name ? undefined : name,
          Description: live.description === (news.description ?? "") ? undefined : news.description,
        };
        if (changes.RouteEntryName === undefined && changes.Description === undefined) return live;
        yield* whenFree(
          c,
          c.rpc(
            "vpc",
            "ModifyRouteEntry",
            { RegionId: c.region, RouteEntryId: routeEntryId, ...changes },
            z.unknown(),
          ),
        );
        return yield* settled;
      }).pipe(turn),
    delete: ({ output }) =>
      Effect.gen(function* () {
        const c = yield* client(output.region);
        const { routeTableId, routeEntryId } = output;
        yield* destroy(
          whenFree(
            c,
            c.rpc(
              "vpc",
              "DeleteRouteEntry",
              { RegionId: c.region, RouteEntryId: routeEntryId },
              z.unknown(),
            ),
          ),
          get(c, routeTableId, routeEntryId),
        );
      }).pipe(turn),
  };
});
