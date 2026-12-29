import { replayMode } from "../lib/dev-replay.ts";
import { lookupFinishPrinting } from "./catalog/catalog.ts";
import { parseCardSearch, SearchInputError } from "./card-search.ts";

/** Ungraded copies of one card are compared within one finish, so a search for an exact card without one could never name a pick.
 * The catalog fills it in when the card was printed in a single finish. Otherwise the search asks, before anything is charged. */
export async function withSearchFinish(body: unknown, signal?: AbortSignal, lookup: typeof lookupFinishPrinting = lookupFinishPrinting): Promise<unknown> {
    let criteria: ReturnType<typeof parseCardSearch>;
    // The search itself explains what is wrong with a request it can't read.
    try { criteria = parseCardSearch(body); } catch { return body; }
    if (criteria.grader !== "raw" || criteria.finish !== "any" || !criteria.set || !criteria.number || replayMode() !== "off") return body;
    const card = await lookup(criteria.name, criteria.number, signal, criteria.set);
    if (!card) throw new SearchInputError("We couldn’t confirm this printing. Check the set and full number at the bottom of the card, or scan again.");
    const finish = card.exclusiveFinish;
    if (!finish) throw new SearchInputError("Choose the card's finish first, so copies of the same printing are compared.");
    return { ...body as object, finish };
}
