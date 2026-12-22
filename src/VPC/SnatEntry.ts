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
import { findInPages } from "../Pagination.js";
import type { Client } from "../Protocol/client.js";
import type { Params } from "../Protocol/common.js";
import type { AliyunRegion } from "../Region.js";
import { deletion, destroy, oneAtATime, PAGE_SIZE, ready, whenFree } from "./api.js";

export interface SnatEntryProps {
  region?: AliyunRegion;
  name?: string;
  /** The `snatTableId` of a `VPC.NatGateway`. Changing it replaces the entry. */
  snatTableId: string;
  /** The switch whose private addresses go out. Give either this or `sourceCidr`. */
  sourceVSwitchId?: string;
  /** The private addresses that go out, such as `10.0.0.0/16`. */
  sourceCidr?: string;
  /**
   * The addresses that the outside sees: the elastic IP addresses of an internet gateway, or
   * the NAT addresses of a VPC gateway.
   */
  snatIps: [string, ...string[]];
  /** Keep a client on the same address for the same destination. @default false */
  eipAffinity?: boolean;
}
export interface SnatEntryAttributes {
  snatEntryId: string;
  snatTableId: string;
  natGatewayId: string;
  sourceVSwitchId?: string;
  sourceCidr?: string;
  snatIps: string[];
  eipAffinity: boolean;
  name: string;
  region: string;
  status: string;
}
/**
 * Lets a switch or a range of private addresses reach what is outside its VPC through a NAT
 * gateway. A gateway has one entry for every source.
 */
export type SnatEntry = Resource<"Aliyun.VPC.SnatEntry", SnatEntryProps, SnatEntryAttributes>;
export const SnatEntry = Resource<SnatEntry>("Aliyun.VPC.SnatEntry");

const text = z
  .string()
  .nullish()
  .transform((value) => value || undefined);
const schema = z.object({
  TotalCount: z.number(),
  SnatTableEntries: z.object({
    SnatTableEntry: z.array(
      z.object({
        SnatEntryId: z.string(),
        SnatTableId: z.string(),
        NatGatewayId: text,
        SnatEntryName: text,
        SourceVSwitchId: text,
        SourceCIDR: text,
        SnatIp: z.string(),
        EipAffinity: z.coerce.string().nullish(),
        Status: z.string(),
      }),
    ),
  }),
});
type Row = z.infer<typeof schema>["SnatTableEntries"]["SnatTableEntry"][number];
const find = Effect.fn(function* (
  c: Client,
  snatTableId: string,
  filter: Params,
  wanted: (row: Row) => boolean,
) {
  const row = yield* findInPages(
    "DescribeSnatTableEntries",
    PAGE_SIZE,
    (page) =>
      c.rpc(
        "vpc",
        "DescribeSnatTableEntries",
        { RegionId: c.region, SnatTableId: snatTableId, ...filter, ...page },
        schema,
      ),
    (page) => page.SnatTableEntries.SnatTableEntry,
    wanted,
  );
  return (
    row && {
      snatEntryId: row.SnatEntryId,
      snatTableId: row.SnatTableId,
      natGatewayId: row.NatGatewayId ?? "",
      sourceVSwitchId: row.SourceVSwitchId,
      sourceCidr: row.SourceCIDR,
      snatIps: row.SnatIp.split(",").map((ip) => ip.trim()),
      eipAffinity: row.EipAffinity === "1",
      name: row.SnatEntryName ?? "",
      region: c.region,
      status: row.Status,
    }
  );
});
const get = (c: Client, snatTableId: string, id: string) =>
  find(c, snatTableId, { SnatEntryId: id }, (row) => row.SnatEntryId === id);
/** The entry for the same source. A gateway does not take a second one. */
const occupying = (c: Client, { snatTableId, sourceVSwitchId, sourceCidr }: SnatEntryProps) =>
  optional(
    find(
      c,
      snatTableId,
      sourceVSwitchId ? { SourceVSwitchId: sourceVSwitchId } : { SourceCIDR: sourceCidr },
      (row) =>
        sourceVSwitchId
          ? row.SourceVSwitchId === sourceVSwitchId
          : row.SourceCIDR === sourceCidr && !row.SourceVSwitchId,
    ),
  );
const sameIps = (a: readonly string[], b: readonly string[]) =>
  [...a].sort().join() === [...b].sort().join();

export const snatEntryProvider = provider(SnatEntry, (client) => {
  const turn = oneAtATime();
  return {
    stables: ["snatEntryId", "snatTableId", "natGatewayId", "region"],
    diff: ({ olds, news, output }) =>
      replacement<SnatEntryProps>({ client, olds, news, output }, [
        "snatTableId",
        "sourceVSwitchId",
        "sourceCidr",
      ]).pipe(
        // Sources of one gateway must not cover each other.
        Effect.flatMap((diff) => makingRoom(diff, { client, olds, news, output }, ["snatTableId"])),
      ),
    read: ({ id, instanceId, olds, output, previous }) =>
      Effect.gen(function* () {
        const c = yield* client(output?.region ?? olds?.region);
        if (output) return yield* optional(get(c, output.snatTableId, output.snatEntryId));
        if (!olds?.snatTableId || !(olds.sourceVSwitchId || olds.sourceCidr)) return;
        const live = yield* occupying(c, olds);
        if (!live) return;
        // A generated name is unique, so an entry that has it comes from this resource.
        return !olds.name && live.name === (yield* physical(id, instanceId))
          ? live
          : unownedUnlessPrevious(live, previous, "snatEntryId");
      }),
    reconcile: ({ id, instanceId, news, output }) =>
      Effect.gen(function* () {
        const { snatTableId, sourceVSwitchId, sourceCidr, snatIps } = news;
        if (Boolean(sourceVSwitchId) === Boolean(sourceCidr))
          return yield* invalid("An SNAT entry has either a sourceVSwitchId or a sourceCidr");
        const wanted = [...new Set(snatIps.map((ip) => ip.trim()))];
        if (!wanted.length || wanted.some((ip) => !z.ipv4().safeParse(ip).success))
          return yield* invalid("The snatIps of an SNAT entry are one or more IPv4 addresses");
        const c = yield* client(news.region);
        const name = yield* physical(id, instanceId, news.name);
        const eipAffinity = news.eipAffinity === true;
        const settings = {
          RegionId: c.region,
          SnatTableId: snatTableId,
          SnatIp: wanted.join(),
          SnatEntryName: name,
          EipAffinity: eipAffinity ? 1 : 0,
        };
        const known = output
          ? yield* stillThere(
              `SNAT entry ${output.snatEntryId}`,
              get(c, snatTableId, output.snatEntryId),
            )
          : yield* occupying(c, news);
        // A generated name is unique, so an entry that has it comes from this resource.
        if (known && !output && (news.name || known.name !== name))
          yield* approved("SNAT entry", instanceId, "snatEntryId", known.snatEntryId);
        const snatEntryId =
          known?.snatEntryId ??
          (yield* whenFree(
            c,
            c.rpc(
              "vpc",
              "CreateSnatEntry",
              {
                ...settings,
                SourceVSwitchId: sourceVSwitchId,
                SourceCIDR: sourceCidr,
                ClientToken: randomUUID(),
              },
              z.object({ SnatEntryId: z.string() }),
            ),
          )).SnatEntryId;
        const settled = ready(get(c, snatTableId, snatEntryId));
        const live = yield* settled;
        if (live.name === name && live.eipAffinity === eipAffinity && sameIps(live.snatIps, wanted))
          return live;
        yield* whenFree(
          c,
          c.rpc(
            "vpc",
            "ModifySnatEntry",
            { ...settings, SnatEntryId: snatEntryId, ClientToken: randomUUID() },
            z.unknown(),
          ),
        );
        return yield* settled;
      }).pipe(turn),
    delete: ({ output, instanceId }) =>
      Effect.gen(function* () {
        const c = yield* client(output.region);
        const { snatTableId, snatEntryId } = output;
        yield* destroy(
          whenFree(
            c,
            c.rpc(
              "vpc",
              "DeleteSnatEntry",
              { ...deletion(c, instanceId), SnatTableId: snatTableId, SnatEntryId: snatEntryId },
              z.unknown(),
            ),
          ),
          get(c, snatTableId, snatEntryId),
        );
      }).pipe(turn),
  };
});
