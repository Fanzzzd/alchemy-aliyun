import { z } from "zod";

/**
 * The tag that tells which resource something belongs to, when it has an ID in place of a
 * name. A create whose answer got lost then does not leave anything behind that nobody knows.
 */
export const OWNER = "alchemy:instance";
/** The parameters that put the tag of its owner on a new resource, or look for it. */
export const ownedBy = (instanceId: string) => ({
  "Tag.1.Key": OWNER,
  "Tag.1.Value": instanceId,
});
const text = z.string().nullish();
/** The tags of a resource. NAT gateways have other names for the fields. */
export const tagged = z.object({
  Tag: z
    .array(z.object({ Key: text, Value: text, TagKey: text, TagValue: text }))
    .nullish()
    .transform((tags) => tags ?? []),
});
/** Whether a resource has the tag of this owner. A filter that nobody applied would show all. */
export const isOwnedBy =
  (instanceId: string) =>
  ({ Tags }: { Tags?: z.output<typeof tagged> | null }) =>
    Tags?.Tag.some(
      (t) => (t.Key ?? t.TagKey) === OWNER && (t.Value ?? t.TagValue) === instanceId,
    ) === true;
