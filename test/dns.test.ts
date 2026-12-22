import { Effect } from "effect";
import { expect, it } from "vitest";
import * as Aliyun from "../src/index.ts";
import { inCloud } from "./world.ts";

it(
  "changes a DNS.RecordSet as a whole: it keeps, updates, adds and removes records",
  inCloud(async ({ cloud, deploy, destroy, drift }) => {
    const set = (records: { name: string; type: "A" | "TXT"; value: string; ttl?: number }[]) =>
      Aliyun.DNS.RecordSet("Records", { zone: "example.app", records }).pipe(
        Effect.map(({ records }) => ({ records })),
      );
    const live = () =>
      [...cloud.dns.values()].map((r) => [r.RR, r.Type, r.Value, r.TTL].join(" ")).toSorted();
    const kept = { name: "kept.example.app", type: "A", value: "192.0.2.1" } as const;
    const first = [
      kept,
      { name: "example.app", type: "TXT", value: "one" },
      { name: "gone.example.app", type: "A", value: "192.0.2.2" },
    ] as const;
    const created = await deploy(set([...first]));
    expect(created.outputs).toMatchObject({
      records: [
        { name: "kept.example.app", zone: "example.app", ttl: 600 },
        { name: "example.app", zone: "example.app", value: "one" },
        { name: "gone.example.app" },
      ],
    });
    expect(live()).toEqual(["@ TXT one 600", "gone A 192.0.2.2 600", "kept A 192.0.2.1 600"]);

    const second = [
      kept,
      { name: "example.app", type: "TXT", value: "two" },
      { name: "new.example.app", type: "A", value: "192.0.2.3", ttl: 1200 },
    ] as const;
    cloud.actions.length = 0;
    await deploy(set([...second]));
    expect(live()).toEqual(["@ TXT two 600", "kept A 192.0.2.1 600", "new A 192.0.2.3 1200"]);
    expect(cloud.actions.filter((a) => /^(Add|Update|Delete)/.test(a))).toEqual([
      "UpdateDomainRecord",
      "AddDomainRecord",
      "DeleteDomainRecord",
    ]);
    expect((await deploy(set([...second]))).summary.noop).toBe(1);

    // Someone removes a record by hand.
    const [id] = [...cloud.dns].find(([, r]) => r.RR === "new") ?? [];
    cloud.dns.delete(id ?? "");
    const report = await drift(set([...second]));
    expect(report.resources.map((r) => r.status)).not.toEqual(["in-sync"]);

    await destroy(set([...second]));
    expect(live()).toEqual([]);
  }),
);
