import { createHash, createHmac } from "node:crypto";
import type { Credentials } from "../AuthProvider.js";
export type Params = Record<string, string | boolean | number | undefined>;
export interface Request extends Credentials {
  method: "GET" | "POST" | "PUT" | "DELETE" | "HEAD";
  date: Date;
  query?: Params;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
}
export const sha256 = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");
export const hmac = (key: string | Buffer, s: string) =>
  createHmac("sha256", key).update(s).digest();
export const encode = (s: string) =>
  encodeURIComponent(s).replace(
    /[!'()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
export const pathOf = (s: string) => s.split("/").map(encode).join("/");
export const queryOf = (p: Params = {}, oss = false) =>
  Object.entries(p)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => [encode(k), encode(String(v))])
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => (oss && !v ? k : k + "=" + v))
    .join("&");
export const normalize = (headers: Record<string, string> = {}) =>
  Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v.trim()]));
export const canonicalHeaders = (h: Record<string, string>, keys: string[]) =>
  keys.map((k) => k + ":" + h[k] + "\n").join("");
export const timestamp = (date: Date) => date.toISOString().slice(0, 19) + "Z";
