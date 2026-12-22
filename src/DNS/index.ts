import { Resource } from "alchemy/Resource";
import { Unowned } from "alchemy/AdoptPolicy";
import * as DNS from "alchemy/DNS/Adapter";
import { deepEqual, isResolved, type Diff } from "alchemy/Diff";
import { retain } from "alchemy/RemovalPolicy";
import { Effect, type Layer } from "effect";
import { z } from "zod";
import { provider, optional, replacement } from "../Lifecycle.js";
import type { Client } from "../Protocol/client.js";
import { invalid } from "../Errors.js";

export * from "./Domain.js";
export * from "./DescribeDomainRecords.js";
export * from "./DescribeDomainRecordsHttp.js";
export * from "./AddDomainRecord.js";
export * from "./AddDomainRecordHttp.js";
export * from "./bindings.js";
export type { DomainRef, DomainTarget } from "./api.js";

const row = z.object({
  RecordId: z.string(),
  DomainName: z.string(),
  RR: z.string(),
  Type: z.string(),
  Value: z.string(),
  TTL: z.coerce.number(),
  Line: z.string().default("default"),
  Priority: z.coerce.number().nullish(),
});
const domains = z.object({
  TotalCount: z.coerce.number(),
  Domains: z.object({ Domain: z.array(z.object({ DomainName: z.string() })) }),
});
const recordList = z.object({
  TotalCount: z.coerce.number(),
  DomainRecords: z.object({ Record: z.array(row) }),
});
export interface RecordProps {
  name: string;
  zone?: string;
  value: string;
  type: DNS.DnsRecordType | "MX" | "NS" | "CAA";
  ttl?: number;
  priority?: number;
  line?: string;
  region?: string;
}
const normalize = DNS.normalizeDnsName;
const belongs = (name: string, zone: string) => name === zone || name.endsWith("." + zone);
function canonicalRecord(record: RecordProps, output?: Pick<Attributes, "zone">) {
  const zone = record.zone?.trim() || output?.zone;
  return {
    ...record,
    name: normalize(record.name),
    zone: zone && normalize(zone),
    value: record.type === "CNAME" ? normalize(record.value) : record.value,
    ttl: record.ttl ?? 600,
    line: record.line ?? "default",
    priority: record.type === "MX" ? (record.priority ?? 10) : undefined,
  };
}
const resolve = Effect.fn(function* (c: Client, record: RecordProps) {
  const p = canonicalRecord(record);
  const { name } = p;
  let zone = p.zone;
  if (!zone) {
    const zones: string[] = [];
    for (let page = 1; ; page++) {
      const r = yield* c.rpc(
        "alidns",
        "DescribeDomains",
        { PageNumber: page, PageSize: 100 },
        domains,
      );
      zones.push(...r.Domains.Domain.map((x) => normalize(x.DomainName)));
      if (page * 100 >= r.TotalCount) break;
    }
    zone = zones
      .filter((candidate) => belongs(name, candidate))
      .toSorted((a, b) => b.length - a.length)[0];
  }
  if (!zone || !belongs(name, zone))
    return yield* invalid("No authoritative AliDNS zone for " + name);
  return {
    DomainName: zone,
    RR: name === zone ? "@" : name.slice(0, -zone.length - 1),
    Type: p.type,
    Value: p.value,
    TTL: p.ttl,
    Line: p.line,
    Priority: p.priority,
  };
});
const attrs = (c: Client, r: z.infer<typeof row>) => ({
  recordId: r.RecordId,
  region: c.region,
  name: normalize(r.RR === "@" ? r.DomainName : r.RR + "." + r.DomainName),
  zone: normalize(r.DomainName),
  line: r.Line,
  priority: r.Type === "MX" ? (r.Priority ?? 10) : undefined,
  type: r.Type,
  value: r.Type === "CNAME" ? normalize(r.Value) : r.Value,
  ttl: r.TTL,
});
type Attributes = ReturnType<typeof attrs>;
/**
 * One record of a domain in Alibaba Cloud DNS. Without a `zone` it goes to the longest
 * domain of the account that its name ends with.
 */
export type Record = Resource<"Aliyun.DNS.Record", RecordProps, Attributes>;
export const Record = Resource<Record>("Aliyun.DNS.Record");
const get = Effect.fn(function* (c: Client, RecordId: string) {
  const r = yield* optional(c.rpc("alidns", "DescribeDomainRecordInfo", { RecordId }, row));
  if (r) return attrs(c, r);
});
const find = Effect.fn(function* (c: Client, p: RecordProps) {
  const desired = yield* resolve(c, p);
  for (let page = 1; ; page++) {
    const r = yield* c.rpc(
      "alidns",
      "DescribeDomainRecords",
      {
        DomainName: desired.DomainName,
        RRKeyWord: desired.RR,
        Type: desired.Type,
        SearchMode: "COMBINATION",
        PageNumber: page,
        PageSize: 100,
      },
      recordList,
    );
    const match = r.DomainRecords.Record.find(
      (x) =>
        normalize(x.RR) === desired.RR &&
        x.Line === desired.Line &&
        x.Type === desired.Type &&
        attrs(c, x).value === desired.Value,
    );
    if (match) return attrs(c, match);
    if (page * 100 >= r.TotalCount) return;
  }
});
const write = Effect.fn(function* (c: Client, p: RecordProps, existing?: Attributes) {
  const { DomainName, ...values } = yield* resolve(c, p);
  if (
    existing &&
    normalize(p.name) === existing.name &&
    existing.zone === DomainName &&
    existing.type === values.Type &&
    existing.value === values.Value &&
    existing.ttl === values.TTL &&
    existing.line === values.Line &&
    existing.priority === values.Priority
  )
    return existing;
  const id = z.object({ RecordId: z.string() });
  const r = existing
    ? yield* c.rpc("alidns", "UpdateDomainRecord", { ...values, RecordId: existing.recordId }, id)
    : yield* c.rpc("alidns", "AddDomainRecord", { ...values, DomainName }, id);
  return (yield* get(c, r.RecordId)) ?? (yield* invalid("Missing DNS record after write"));
});
const remove = (c: Client, r: Attributes) =>
  optional(c.rpc("alidns", "DeleteDomainRecord", { RecordId: r.recordId }, z.unknown())).pipe(
    Effect.asVoid,
  );
export const recordProvider = provider(Record, (client) => ({
  stables: ["recordId", "zone", "region", "name"],
  diff: ({ olds, news, output }) =>
    Effect.gen(function* () {
      const diff = yield* replacement<RecordProps>(
        { client, olds, news, output, normalizeIdentity: normalize },
        ["name", "zone"],
      );
      if (diff || !isResolved<RecordProps>(news)) return diff;
      if (deepEqual(canonicalRecord(olds, output), canonicalRecord(news, output)))
        return { action: "noop" } satisfies Diff;
    }),
  read: ({ output, olds }) =>
    Effect.gen(function* () {
      const c = yield* client(output?.region ?? olds.region);
      if (output) return yield* get(c, output.recordId);
      const found = yield* find(c, olds);
      return found && Unowned(found);
    }),
  reconcile: ({ news, output }) =>
    client(news.region).pipe(Effect.flatMap((c) => write(c, news, output))),
  delete: ({ output }) => client(output.region).pipe(Effect.flatMap((c) => remove(c, output))),
}));

export type RecordSetProps =
  | { zone?: string; records: DNS.DnsRecord[] }
  | { zone?: string; names: string[]; target: string };
/**
 * Several records that change together. The DNS adapter declares it for a
 * resource with a custom domain.
 */
export type RecordSet = Resource<
  "Aliyun.DNS.RecordSet",
  RecordSetProps,
  { records: Attributes[] },
  DNS.DnsAliasSetBinding
>;
export const RecordSet = Resource<RecordSet>("Aliyun.DNS.RecordSet");
function desiredRecords(props: RecordSetProps, names: string[] = []): RecordProps[] {
  if ("records" in props) return props.records.map((r) => ({ ...r, zone: props.zone }));
  return [...new Set([...props.names, ...names])].map((name) => ({
    zone: props.zone,
    name,
    type: "CNAME",
    value: props.target,
  }));
}
export const setProvider = provider(RecordSet, (client) => ({
  read: ({ output, olds }) =>
    Effect.gen(function* () {
      const c = yield* client();
      if (!output) {
        const found = (yield* Effect.forEach(desiredRecords(olds), (p) => find(c, p))).filter(
          (r) => r !== undefined,
        );
        return found.length ? Unowned({ records: found }) : undefined;
      }
      const live = yield* Effect.forEach(output.records, (r) => get(c, r.recordId));
      return { records: live.filter((r) => r !== undefined) };
    }),
  reconcile: ({ output, news, bindings }) =>
    Effect.gen(function* () {
      const c = yield* client();
      const remaining = new Map(output?.records.map((r) => [r.recordId, r]));
      const records: Attributes[] = [];
      for (const p of desiredRecords(
        news,
        bindings.flatMap((b) => b.data.names ?? []),
      )) {
        const previous = [...remaining.values()].find(
          (r) =>
            r.name === normalize(p.name) &&
            r.type === p.type &&
            (!p.zone || normalize(p.zone) === r.zone) &&
            r.value === (p.type === "CNAME" ? normalize(p.value) : p.value),
        );
        if (previous) remaining.delete(previous.recordId);
        const other =
          previous ??
          [...remaining.values()].find(
            (r) =>
              r.name === normalize(p.name) &&
              r.type === p.type &&
              (!p.zone || normalize(p.zone) === r.zone),
          );
        if (other) remaining.delete(other.recordId);
        records.push(yield* write(c, p, other));
      }
      for (const r of remaining.values()) yield* remove(c, r);
      return { records };
    }),
  delete: ({ output }) =>
    Effect.gen(function* () {
      const c = yield* client();
      for (const r of output.records) yield* remove(c, r);
    }),
}));
const type = "Aliyun.DNS";
export const Adapter = (options: Pick<DNS.DnsConfig, "zone"> = {}): DNS.DnsConfig<typeof type> => ({
  type,
  ...options,
});
export const adapterLayer: Layer.Layer<DNS.DnsAdapter<unknown>> = DNS.adapterLayer(type, {
  alias: (id, { name, target, zone }) =>
    RecordSet(id, { zone, records: DNS.aliasRecords(name, target) }),
  aliasSet: (id, { names = [], target, zone }) =>
    RecordSet(id, { zone, names, target: target.hostname }),
  records: (id, { records, zone, retain: keep }) =>
    RecordSet(id, { zone, records }).pipe(retain(keep ?? false)),
});
