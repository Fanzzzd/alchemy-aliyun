import { XMLParser, XMLValidator } from "fast-xml-parser";
import { Effect } from "effect";
import { z } from "zod";
import { invalid } from "../Errors.js";
export const escapeXml = (v: string) =>
  v
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
export const element = (key: string, value: string | boolean | number | undefined) =>
  value === undefined ? "" : `<${key}>${escapeXml(String(value))}</${key}>`;
export const many = <T extends z.ZodType>(item: T) =>
  z
    .union([z.array(item), item.transform((x) => [x])])
    .optional()
    .default([]);
const parser = new XMLParser({
  parseTagValue: false,
  trimValues: false,
  ignoreAttributes: true,
  // Without this, a numeric reference such as &#13; stays as it is.
  htmlEntities: true,
});
export function parseXml(text: string): unknown {
  if (/<!DOCTYPE|<!ENTITY/i.test(text) || XMLValidator.validate(text) !== true)
    throw new Error("Invalid XML");
  return parser.parse(text);
}
export function decode<T>(schema: z.ZodType<T>, text: string, xml = false) {
  return Effect.try({
    try: () => schema.parse(!text ? {} : xml ? parseXml(text) : JSON.parse(text)),
    catch: () => invalid("Malformed Aliyun " + (xml ? "XML" : "JSON") + " response"),
  });
}
export const listObjects = z.object({
  ListBucketResult: z.object({
    Contents: many(z.object({ Key: z.string() })),
    NextContinuationToken: z.string().optional(),
    IsTruncated: z.enum(["true", "false"]),
  }),
});
export const deleteObjects = (keys: readonly string[]) =>
  "<Delete><Quiet>false</Quiet>" +
  keys.map((k) => "<Object>" + element("Key", k) + "</Object>").join("") +
  "</Delete>";
export const deleted = z.object({
  DeleteResult: z.object({ Deleted: many(z.object({ Key: z.string() })) }),
});
