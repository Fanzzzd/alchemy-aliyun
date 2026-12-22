import type { Input } from "alchemy/Input";
import { Effect } from "effect";
import { z } from "zod";
import { crArn } from "../Arn.js";
import { attribute, labelOf } from "../BindingSupport.js";
import type { Namespace } from "./Namespace.js";
import type { Repository } from "./Repository.js";

/** An answer that says that the operation went through. The client knows the others. */
export const accepted = z.object({ IsSuccess: z.literal(true) });
export const repoType = z.enum(["PUBLIC", "PRIVATE"]);

/** An Enterprise Edition instance, which this package does not create. */
export interface InstanceRef {
  /** The `cri-` ID of the instance. */
  instanceId: string;
  /** @default the ambient region */
  region?: string;
  /** Its ACS resource name. Without it a grant covers this ID in any region and account. */
  instanceArn?: string;
}
/** What the registry binding works on. A namespace or a repository stands for its instance. */
export type InstanceTarget = InstanceRef | Namespace | Repository;
export const instanceLabel = (target: InstanceTarget) =>
  labelOf<InstanceRef>(target, (ref) => ref.instanceArn ?? ref.instanceId);
export const instanceArn = (target: InstanceTarget): Input<string> =>
  target.instanceArn ?? crArn("*", "*", "instance/" + String(target.instanceId));
/** Read the ID and region of an instance at request time. */
export const locateInstance = Effect.fn(function* (target: InstanceTarget) {
  const instanceId = yield* attribute<string>(target.instanceId);
  const region = yield* attribute<string | undefined>(target.region);
  return Effect.all({ instanceId, region });
});
