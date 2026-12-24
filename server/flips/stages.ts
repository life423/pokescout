// What each stage of a flip search kept and left out, and why: one log line per stage, tied together by the search's id.
// Item ids and prices only: never a title, a seller or who searched.

export function logStage(searchId: string, stage: "cards" | "listings" | "auctions" | "price" | "seller" | "photos" | "answer", facts: Record<string, unknown>): void {
    console.info("flip-stage", JSON.stringify({ searchId, stage, ...facts }));
}
/** How many times each reason came up. */
export function countBy(reasons: Iterable<string>): Record<string, number> {
    const counts: Record<string, number> = {};
    for (const reason of reasons) counts[reason] = (counts[reason] ?? 0) + 1;
    return counts;
}
