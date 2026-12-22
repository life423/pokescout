// Combines a card's two blind photo rounds into one judgment. Pure.
//
// Round 1 judged a shortlist. Round 2 re-judged that round's top three, unmarked, among
// uninspected copies that cost no more. Round 2 therefore decides the order of everything it
// saw; the remaining round 1 copies follow in their old order.
import type { CollectorJudgment, JudgmentConfidence } from "./labels.ts";

export interface RoundComparison {
    firstBest: string | null;
    secondBest: string | null;
    /** "same" copy again, a "challenger" nobody had inspected won, or the rounds "reordered" copies both saw. */
    outcome: "same" | "challenger" | "reordered" | "none acceptable";
    /** Bands each round gave the copies both saw. */
    bands: { id: string; first: string | null; second: string | null }[];
    challengersInspected: number;
    /** Challengers round 2 ranked above every copy round 1 had put in its top three. */
    challengersAboveFirst: number;
    /** Copies costing no more than round 1's best that neither round has looked at. */
    stillUninspected: number;
}

const ORDER: JudgmentConfidence[] = ["low", "medium", "high"];
const lowest = (...values: JudgmentConfidence[]) => ORDER[Math.min(...values.map(value => ORDER.indexOf(value)))]!;

export function mergeRounds(first: CollectorJudgment, second: CollectorJudgment, open: number): { judgment: CollectorJudgment; rounds: RoundComparison } {
    const firstCopies = new Map(first.copies.map(copy => [copy.id, copy])), secondCopies = new Map(second.copies.map(copy => [copy.id, copy]));
    const never = new Map([...first.neverRecommend, ...second.neverRecommend].map(row => [row.id, row]));
    const allowed = (id: string) => !never.has(id);
    const order = [...new Set([...second.top5, ...first.top5.filter(id => !secondCopies.has(id))])].filter(allowed);
    const best = order[0] ?? null;
    const shared = first.copies.filter(copy => secondCopies.has(copy.id));
    const bands = shared.map(copy => ({ id: copy.id, first: copy.band, second: secondCopies.get(copy.id)!.band }));
    const challengersInspected = second.copies.length - shared.length;
    const incumbentRanks = shared.map(copy => second.top5.indexOf(copy.id)).filter(rank => rank >= 0);
    const topIncumbent = incumbentRanks.length ? Math.min(...incumbentRanks) : second.top5.length;
    const outcome = best === null ? "none acceptable" as const : best === first.best ? "same" as const : firstCopies.has(best) ? "reordered" as const : "challenger" as const;
    const stillUninspected = Math.max(0, open - challengersInspected);

    // High needs both rounds to agree and nothing cheaper left unseen. Two inspectors ranking the
    // same copies differently is real doubt; a new winner has only been seen once.
    const confidence = outcome === "same" ? (stillUninspected ? lowest(first.confidence, second.confidence, "medium") : lowest(first.confidence, second.confidence))
        : outcome === "challenger" ? lowest(second.confidence, "medium") : "low";

    // The later, stricter reading replaces the first for copies both rounds saw; round 1 keeps the rest.
    // Round 1 letters are dropped: the merged reason speaks in round 2 letters.
    const copies = [...second.copies, ...first.copies.filter(copy => !secondCopies.has(copy.id)).map(copy => ({ ...copy, letter: undefined, firstRoundOnly: true }))]
        .map(copy => never.has(copy.id) ? { ...copy, neverRecommend: true } : copy);
    const later = (pick: "overgraded" | "undergraded") => copies.filter(copy => copy.vsSeller === pick).map(copy => copy.id);
    return {
        judgment: {
            ...second, best, top5: order.slice(0, 5),
            acceptable: [...new Set([...second.acceptable, ...first.acceptable.filter(id => !secondCopies.has(id))])].filter(allowed),
            overgraded: later("overgraded"), undergraded: later("undergraded"), neverRecommend: [...never.values()], confidence, copies,
        },
        rounds: { firstBest: first.best, secondBest: second.best, outcome, bands, challengersInspected, challengersAboveFirst: second.top5.slice(0, topIncumbent).filter(id => !firstCopies.has(id)).length, stillUninspected },
    };
}
