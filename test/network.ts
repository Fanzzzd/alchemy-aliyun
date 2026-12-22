import { Effect } from "effect";
import * as Aliyun from "../src/index.ts";
import type { World } from "./world.ts";

const { VPC } = Aliyun;
export const zoneId = "cn-hongkong-b";
/** What the emulated network has, by the first part of its IDs. */
export const idsOf = (w: World, kind: string) =>
  [...w.cloud.net.keys()].filter((id) => id.startsWith(kind + "-"));
export const rowOf = (w: World, id: string) => w.cloud.net.get(id) ?? {};
/** Ask the emulated service for something without the package. */
export const byHand = (
  w: World,
  action: string,
  form: Record<string, string>,
  service: "vpc" | "ecs" | "kvstore" | "alidns" = "vpc",
) => {
  const { status, body } = w.cloud.services.rpc(service, action, form);
  if (status !== 200) throw Error(String(body));
  return JSON.parse(String(body));
};
/** A VPC with two switches. */
export const network = Effect.gen(function* () {
  const { vpcId } = yield* VPC.Vpc("Net", { cidrBlock: "10.0.0.0/16" });
  const subnet = (id: string, n: number) =>
    VPC.VSwitch(id, { vpcId, zoneId, cidrBlock: `10.0.${n}.0/24` });
  const one = yield* subnet("One", 1);
  const two = yield* subnet("Two", 2);
  return { vpcId, one: one.vSwitchId, two: two.vSwitchId };
});
/** What a deployment that may take things over ends with. */
export const adopting = (w: World, stack: Parameters<World["adopt"]>[0]) =>
  w.adopt(stack).then(
    () => "adopted",
    (e: unknown) => String(e),
  );
type Form = Record<string, string>;
/** Let somebody else act right after the answer to the first request that `when` picks. */
export const rightAfter = (
  w: World,
  when: (action: string, form: Form) => boolean,
  act: () => void,
) => {
  const { services } = w.cloud;
  const answer = services.rpc;
  let waiting = true;
  services.rpc = (service: string, action: string, form: Form) => {
    const result = answer(service, action, form);
    if (waiting && when(action, form)) {
      waiting = false;
      act();
    }
    return result;
  };
};
/** Keep what is sent to an operation from here on. */
export const formsOf = (w: World, action: string) => {
  const forms: Form[] = [];
  const { services } = w.cloud;
  const answer = services.rpc;
  services.rpc = (service: string, name: string, form: Form) => {
    if (name === action) forms.push(form);
    return answer(service, name, form);
  };
  return forms;
};
