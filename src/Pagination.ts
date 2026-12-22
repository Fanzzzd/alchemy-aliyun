import { Effect } from "effect";
import { invalid, type AliyunError } from "./Errors.js";

/**
 * Go through a list with numbered pages until one has the item. A list that ends before
 * its last item fails, because "not found" would let the caller create a second one or
 * take a live resource for a deleted one.
 */
export const findInPages = Effect.fn(function* <Page extends { TotalCount: number }, Item>(
  what: string,
  pageSize: number,
  request: (page: { PageNumber: number; PageSize: number }) => Effect.Effect<Page, AliyunError>,
  itemsOf: (page: Page) => readonly Item[],
  wanted: (item: Item) => boolean,
) {
  let seen = 0;
  for (let page = 1; ; page++) {
    const answer = yield* request({ PageNumber: page, PageSize: pageSize });
    const items = itemsOf(answer);
    const found = items.find(wanted);
    if (found !== undefined) return found;
    seen += items.length;
    if (seen >= answer.TotalCount) return;
    if (!items.length) return yield* invalid(`${what} ended before its last item`);
  }
});
/** The same for a list that hands out a token for its next page. */
export const findByToken = Effect.fn(function* <Page extends { NextToken?: string | null }, Item>(
  what: string,
  request: (NextToken: string | undefined) => Effect.Effect<Page, AliyunError>,
  itemsOf: (page: Page) => readonly Item[],
  wanted: (item: Item) => boolean,
) {
  const used = new Set<string>();
  let token: string | undefined;
  for (;;) {
    const answer = yield* request(token);
    const found = itemsOf(answer).find(wanted);
    if (found !== undefined || !answer.NextToken) return found;
    if (used.has(answer.NextToken))
      return yield* invalid(`${what} has more items and does not say where to go on`);
    used.add(answer.NextToken);
    token = answer.NextToken;
  }
});
