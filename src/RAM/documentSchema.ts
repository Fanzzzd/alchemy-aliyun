import { z } from "zod";
import { isAcsArn } from "../Arn.js";
import { invalid } from "../Errors.js";

/** A policy field may hold one value or an array of them. */
export function list<T>(value: T | readonly T[]): readonly T[] {
  return Array.isArray(value) ? value : [value as T];
}
/** Parse with `schema`, turning every problem into one `AliyunValidationError`. */
export function checkDocument<T>(schema: z.ZodType<T>, document: unknown, label: string): T {
  const parsed = schema.safeParse(document);
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues.map((issue) =>
    [issue.path.join("."), issue.message].filter(Boolean).join(" "),
  );
  throw invalid(`Invalid ${label}: ${problems.join("; ")}`);
}
const nonEmpty = z.string().refine((s) => s.trim() !== "", "must not be empty");
export const stringSet = z.union([nonEmpty, z.array(nonEmpty).min(1, "must not be empty")]);
const scalar = z.union([z.string(), z.number(), z.boolean()]);
export const conditionSchema = z.record(
  nonEmpty,
  z.record(nonEmpty, z.union([scalar, z.array(scalar).min(1, "must not be empty")])),
);
export const actionSchema = stringSet.refine(
  (value) => list(value).every((a) => a === "*" || /^[\w*?-]+:[\w*?/-]+$/.test(a)),
  'must be "*" or "<service>:<operation>"',
);
export const resourceSchema = stringSet.refine(
  (value) => list(value).every((r) => r === "*" || isAcsArn(r)),
  'must be "*" or an ACS resource name',
);
export const effectSchema = z.enum(["Allow", "Deny"]);
export const documentOf = <S extends z.ZodType>(statement: S) =>
  z.strictObject({
    Version: z.literal("1"),
    Statement: z.array(statement).min(1, "must not be empty"),
  });
