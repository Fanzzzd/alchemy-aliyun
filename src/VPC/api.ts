import { Effect, Semaphore } from "effect";
import { z } from "zod";
import { invalid, isRejection, poll } from "../Errors.js";
import { optional } from "../Lifecycle.js";
import { whilePropagating } from "../Propagation.js";
import type { Client } from "../Protocol/client.js";
import { sha256 } from "../Protocol/common.js";
import type { AliyunRegion } from "../Region.js";

/** What every network resource takes. */
export interface Base {
  region?: AliyunRegion;
  name?: string;
  description?: string;
  /** The ID of a resource to take over. It also needs `--adopt`. */
  adoptId?: string;
}
/** Most items the lists of this API put on a page. */
export const PAGE_SIZE = 50;

/** Wait until a network resource is there and in one of these states. */
export const ready = <A extends { status: string }, E>(
  read: Effect.Effect<A | undefined, E>,
  states: readonly string[] = ["Available"],
) =>
  poll("Network provisioning", optional(read), (v) => !!v && states.includes(v.status)).pipe(
    Effect.flatMap((v) =>
      v ? Effect.succeed(v) : Effect.fail(invalid("Missing network resource")),
    ),
  );
/** What every deletion says. Repeating one is safe while the token is the same. */
export const deletion = (c: Client, instanceId: string) => ({
  RegionId: c.region,
  ClientToken: sha256("delete" + instanceId),
});
/** Delete a network resource, and wait until it is gone. */
export const destroy = <A, E1, E2>(
  remove: Effect.Effect<unknown, E1>,
  read: Effect.Effect<A | undefined, E2>,
) =>
  optional(remove).pipe(
    Effect.andThen(poll("Network deletion", optional(read), (v) => !v)),
    Effect.asVoid,
  );

/**
 * Whether a refusal only means that another change to the same network is under way. Some
 * of these codes are misspelled in the API itself.
 */
const isBusy = (error: unknown) =>
  isRejection(error) &&
  /^TaskConflict$|^IncorrectStatus\.|^Incorrect(?:Vpc|VSwitch|RouteEntry|RouteTable|Eip|Instance)Status$|^IncorretSnatEntryStatus$|^IncorrcetRouteEntryStatus$|^OperationUnsupported\.EipInBinding$/.test(
    (error as { code?: string }).code ?? "",
  );
/**
 * Repeat a change that the API refuses because of another one. It does not take two changes
 * at once to a network, and Alchemy deploys independent resources at the same time.
 */
export const whenFree = <A, E, R>(c: Client, change: Effect.Effect<A, E, R>) =>
  whilePropagating(c, change, isBusy);
/** Let through one change at a time, together with the wait for its end. */
export const oneAtATime = () => {
  const turn = Semaphore.makeUnsafe(1);
  return <A, E, R>(change: Effect.Effect<A, E, R>) => Semaphore.withPermit(turn, change);
};

const switches = z.object({
  VSwitches: z.object({
    VSwitch: z.array(
      z.object({
        VpcId: z.string(),
        Description: z.string().optional(),
        Status: z.string(),
        CidrBlock: z.string(),
        VSwitchName: z.string(),
        VSwitchId: z.string(),
        ZoneId: z.string(),
      }),
    ),
  }),
});
export const getSwitch = Effect.fn(function* (c: Client, id: string) {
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
