import { type CardSearchRequest, type SearchListing, matchesRawCondition } from "../../shared/card-search.ts";
import { sellerCeiling } from "../../shared/condition-wording.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import { CONDITION_CODES } from "../../shared/photo-grade.ts";
import { CONDITION_STEP, MODERN_STEP } from "../../shared/pokescout-price.ts";
import { isModernSet } from "../../shared/sets.ts";
import { sellerDisclosesCardCrease } from "../ebay/card-damage.ts";
import { type ConditionPrices, scoreCopy, sound } from "./final-order.ts";
import { copyChances } from "./copy-chances.ts";
import { limited, type Kind } from "./likely-worth.ts";
import { blamesReaderLogo } from "./listing-printing.ts";
import { sellerRulesOut } from "./strong-grade.ts";

// Which copies need photo checks, a delivery cost and the stronger AI's grade. There is no fixed number. A copy is left alone
// only when the most it could be worth for its price can't reach the fifth place, whatever its photos show. Before December 26
// fixed rules decided this, and they dropped the copy a careful shopper bought, unopened, in two of two searches.

type Condition = Kind | "mint";
type Shares = Readonly<ConditionPrices>;
/** A condition the strong grade can find, read as it usually is: this grade, and this wear on the back, edges and corners. */
const READ_AS: Record<"older" | "modern", Record<Kind, { grade: number; wear: "none-visible" | "trace" | "minor" | "moderate" }>> = {
    older: { "near-mint": { grade: 8, wear: "minor" }, "lightly-played": { grade: 6, wear: "minor" }, "moderately-played": { grade: 4, wear: "moderate" }, "heavily-played": { grade: 3, wear: "moderate" }, damaged: { grade: 1, wear: "moderate" } },
    modern: { "near-mint": { grade: 9, wear: "trace" }, "lightly-played": { grade: 6, wear: "minor" }, "moderately-played": { grade: 4, wear: "moderate" }, "heavily-played": { grade: 3, wear: "moderate" }, damaged: { grade: 1, wear: "moderate" } } };
/** What such a reading makes a copy worth on the scale of the final order, as a share of a near mint one. */
const worthOf = ({ grade, wear }: { grade: number; wear: "none-visible" | "trace" | "minor" | "moderate" }, limit: Kind, shares: Shares) => limited(copyChances({ grade, cgcGrade: Math.min(10, grade + 0.5),
    findings: (["back", "edges", "corners"] as const).map(area => ({ area, severity: wear, detail: "", photoIndices: [1] })) }), limit)
    .reduce((sum, chance, index) => sum + chance * shares[CONDITION_CODES[index]!] / shares.NM, 0);
/** What a copy could turn out to be, and how likely each of those is. A damaged one is never shown above a sound copy, so it is worth nothing here. */
const outcomes = (chance: readonly number[], limit: Kind, modern: boolean, shares: Shares): Outcome[] => KINDS.map((condition, index) => ({ chance: chance[index]!,
    condition: worse(condition, limit), worth: condition === "damaged" || limit === "damaged" ? 0 : worthOf(READ_AS[modern ? "modern" : "older"][condition], limit, shares) }));

/** The picks shown. Until this many graded copies can be shown, any copy matters. */
export const PICKS_WANTED = 5;
const KINDS: Kind[] = ["near-mint", "lightly-played", "moderately-played", "heavily-played", "damaged"];
const worse = (a: Kind, b: Kind) => KINDS.indexOf(a) > KINDS.indexOf(b) ? a : b;
/** What the strong grade made of each condition the first check named, in 1,892 copies that got both: how many turned out near mint or better,
 * lightly, moderately and heavily played, and damaged. No older copy was called mint, so that row holds the modern ones. */
const AFTER_FIRST: Record<"older" | "modern", Record<Condition, number[]>> = {
    older: { mint: [24, 2, 0, 0, 0], "near-mint": [23, 7, 9, 0, 0], "lightly-played": [159, 85, 185, 21, 4], "moderately-played": [61, 59, 675, 97, 42], "heavily-played": [1, 1, 71, 28, 39], damaged: [0, 1, 6, 8, 84] },
    modern: { mint: [24, 2, 0, 0, 0], "near-mint": [66, 2, 0, 0, 0], "lightly-played": [97, 13, 3, 3, 0], "moderately-played": [8, 0, 2, 1, 0], "heavily-played": [3, 0, 0, 1, 0], damaged: [1, 0, 0, 0, 0] } };
/** Few modern copies looked worn, so each of their rows also counts as ten older copies. */
const BORROWED = 10;
/** What the first check called 3,787 confirmed copies. A copy it hasn't seen is expected to be like them, whatever its title says. */
const FIRST_LOOKS: Record<"older" | "modern", Record<Condition, number>> = {
    older: { mint: 2, "near-mint": 76, "lightly-played": 895, "moderately-played": 1670, "heavily-played": 425, damaged: 263 },
    modern: { mint: 56, "near-mint": 143, "lightly-played": 219, "moderately-played": 30, "heavily-played": 4, damaged: 4 } };
const sharesOf = (counts: readonly number[]) => { const all = counts.reduce((sum, count) => sum + count, 0); return counts.map(count => count / all); };
/** The chance of each condition after the first check named this one, or before any check. */
const CHANCES = Object.fromEntries((["older", "modern"] as const).map(age => {
    const after = Object.fromEntries(Object.entries(AFTER_FIRST[age]).map(([first, counts]) => {
        const older = sharesOf(AFTER_FIRST.older[first as Condition]);
        return [first, sharesOf(age === "modern" ? counts.map((count, index) => count + BORROWED * older[index]!) : counts)];
    })) as Record<Condition, number[]>;
    const looks = Object.entries(FIRST_LOOKS[age]) as [Condition, number][];
    return [age, { ...after, unseen: sharesOf(KINDS.map((_, index) => looks.reduce((sum, [first, count]) => sum + count * after[first][index]!, 0))) }];
})) as Record<"older" | "modern", Record<Condition | "unseen", number[]>>;
/** The best condition that 19 of 20 copies stayed within, where the first check called them this and named major wear. It is wrong about one
 * time in twenty, so on its own it only sets the order. */
const MOST_AFTER: Partial<Record<Condition, Kind>> = { "heavily-played": "moderately-played", damaged: "moderately-played" };

/** 3 near mint or better, 2 lightly played, 1 played, 0 heavily worn or damaged. */
export type Level = 0 | 1 | 2 | 3;
const KIND_LEVEL: Record<Condition, Level> = { mint: 3, "near-mint": 3, "lightly-played": 2, "moderately-played": 1, "heavily-played": 0, damaged: 0 };

export interface Outcome { chance: number; condition: Kind; /** What it would sell for beside a near mint one, by this card's own prices where they are known. */ worth: number }
const isClean = ({ condition }: Outcome) => KIND_LEVEL[condition] >= 2;
export interface Prospect {
    cents: number;
    /** The most the copy could be worth, whatever its photos show, as a share of a near mint one. */
    most: number;
    /** What it is probably worth, or in a search for one condition how likely it is to fit. It only sets the order of the work. */
    likely: number;
    /** What it is probably worth by the usual steps between conditions, which is how `most` and a graded copy's `worth` are measured. */
    usual: number;
    /** Everything it could turn out to be. */
    outcomes: Outcome[];
    /** The best condition the copy could turn out to have. */
    best: Level;
    /** Its full check has been done. */
    checked: boolean;
    /** Its chances say that it is lightly played or better, or fits the one condition searched for, more often than not. */
    clean: boolean;
    /** Damaged by its seller's own word. The picks show such a copy only below every sound one. */
    damaged?: boolean;
    /** Its seller's words keep it out of this search whatever its photos show, so nothing is spent on it. */
    ruledOut?: boolean;
}
/** `worth` and `level` are null for a copy that can't be shown in this search, or only below every sound one. A weight under 1 is a copy whose grade isn't in yet. */
export interface Rival { cents: number; /** By the usual steps between conditions. */ worth: number | null; /** By this card's own prices. */ value: number | null; level: Level | null; weight: number }
/** When a copy was strongly graded and what was known about it at the start, kept with the search's record.
 * Times are performance.now(). No ready means it never got that far, no start that it was never graded, no level that no grade came back. */
export interface GradeStep extends Partial<Pick<Prospect, "best" | "clean" | "most" | "likely">> {
    ready?: number; start?: number; end?: number;
    cents: number;
    /** The condition the first check named. */
    first?: string | null;
    level?: Level | null;
    /** Why it was left alone, and since when. Gone once it matters again. */
    skip?: { at: number; stage: "look" | "check" | "delivery" | "grade"; why: Settled };
    /** The lookup of a missing delivery cost. No start means it was never asked for, "no-calls" that eBay was never reached. */
    delivery?: { ready: number; start?: number; end?: number; result?: "quoted" | "no-quote" | "price-changed" | "gone" | "failed" | "no-calls" | "asked-before" };
}
/** Its seller's words, or five graded copies worth more for their price than it could be. */
export type Settled = "ruled-out" | "beaten";

type Wanted = Pick<CardSearchRequest, "condition" | "set">;
/** Searches for one condition only, where every copy that fits is worth the same. In the others a cleaner copy is worth more. */
export const onlyOneCondition = (criteria: Pick<CardSearchRequest, "condition">) =>
    !["any", "exclude-damaged", "lightly-played-or-better", "moderately-played-or-better"].includes(criteria.condition ?? "any");

/** What a copy could turn out to be, from its first full check once there is one, and never better than its seller says. `prices` are what this card
 * sells for in each condition. They order the work, and never rule a copy out. */
export function prospect(listing: Pick<SearchListing, "title" | "condition">, cents: number, criteria: Wanted, review?: ListingReview, prices: ConditionPrices | null = null): Prospect {
    const { title, condition } = listing, modern = isModernSet(criteria.set ?? ""), steps = modern ? MODERN_STEP : CONDITION_STEP;
    const assessment = review?.conditionAssessment;
    // A first check that counted the printed e-Reader logo as damage says nothing.
    const first = assessment?.condition && !(criteria.set && blamesReaderLogo(assessment, criteria.set)) ? assessment.condition : null, checked = first !== null;
    if (sellerRulesOut(title, condition, criteria)) return { cents, most: 0, likely: 0, usual: 0, best: 0, outcomes: [], checked, clean: false, ruledOut: true };
    const limit = worse(sellerCeiling(title, condition) ?? "near-mint", sellerDisclosesCardCrease([title]) ? "moderately-played" : "near-mint");
    const chance = CHANCES[modern ? "modern" : "older"][first ?? "unseen"], each = outcomes(chance, limit, modern, prices ?? steps);
    // Every copy that fits a search for one condition is worth the same, so only how likely it fits and its price count.
    if (onlyOneCondition(criteria)) {
        const fits = each.reduce((sum, { chance, condition: kind }) => sum + (fitsSearch(kind, criteria) ? chance : 0), 0);
        return { cents, most: 1, likely: fits, usual: 1, best: 3, outcomes: each, checked, clean: fits > 0.5 };
    }
    const worn = assessment?.findings?.some(finding => finding.severity === "major" && finding.photoIndices.length > 0);
    const highest = worse(limit, first && worn && MOST_AFTER[first] || "near-mint");
    const worth = (rows: Outcome[]) => rows.reduce((sum, row) => sum + row.chance * row.worth, 0);
    return { cents, most: worthOf({ grade: 10, wear: "none-visible" }, highest, steps), likely: worth(each), usual: worth(prices ? outcomes(chance, limit, modern, steps) : each), outcomes: each,
        best: KIND_LEVEL[highest], checked, clean: each.reduce((sum, row) => sum + (isClean(row) ? row.chance : 0), 0) > 0.5, ...(limit === "damaged" && { damaged: true }) };
}
/** A strong grade says mint or near mint, and a search for either takes both here: which of them it is can't be told beforehand. */
const fitsSearch = (kind: Kind, { condition }: Wanted) => kind === (condition === "mint" || condition === "mint-or-near-mint" ? "near-mint" : condition);

/** A strongly graded copy as the others have to beat it, valued as the final order values it. */
export function rival(listing: Pick<SearchListing, "id" | "title" | "condition">, review: ListingReview, cents: number, criteria: Wanted, prices: ConditionPrices | null = null): Rival {
    const assessment = review.conditionAssessment, unshown = { cents, worth: null, value: null, level: null, weight: 1 };
    if (!assessment?.condition || !matchesRawCondition(criteria.condition, assessment)) return unshown;
    if (onlyOneCondition(criteria)) return { cents, weight: 1, level: 3, worth: 1, value: 1 };
    const offer = { details: { id: listing.id, title: listing.title, cardCondition: listing.condition, conditionNotes: [] }, review: { ...review, refreshedTerms: { ...review.refreshedTerms!, total: cents / 100 } } };
    if (!sound(offer)) return unshown;
    const worth = scoreCopy(offer, isModernSet(criteria.set ?? "") ? MODERN_STEP : CONDITION_STEP, 0).value;
    // A copy whose corners or back nobody could see is no proof that a clean one was found, so better shown ones still get their look.
    const level = KIND_LEVEL[assessment.condition];
    return { cents, weight: 1, level: review.cautiousGrade && level > 1 ? 1 : level, worth, value: prices ? scoreCopy(offer, prices, 0).value / prices.NM : worth };
}

/** What a copy whose grade isn't in yet will probably come to. */
export const expected = (copy: Prospect, weight: number, criteria: Pick<CardSearchRequest, "condition">): Rival => onlyOneCondition(criteria)
    ? { cents: copy.cents, weight: weight * copy.likely, worth: 1, value: 1, level: 3 }
    : { cents: copy.cents, weight, worth: copy.usual, value: copy.likely, level: copy.clean ? copy.best : Math.max(0, copy.best - 1) as Level };

/** Why no grade this copy could get would change the picks, going by the copies graded so far, or null while one could.
 * Without `fill`, a copy that could fill up the picks but not lead them counts as settled too. */
export function whySettled(copy: Prospect, graded: Iterable<Rival>, fill = true): Settled | null {
    if (copy.ruledOut) return "ruled-out";
    const shown = [...graded].filter(other => other.worth !== null), value = (other: Rival) => other.worth! / other.cents;
    // The five always hold the best clean copy. One that looks clean, or that nobody has checked yet, may be it until a clean one costs no more.
    // One that looks near mint is only settled by a near mint one: Dark Charizard 4/82 lost its near mint copy to lightly played ones at a third of the price.
    if (copy.best >= 2 && (copy.clean || !copy.checked) && shown.filter(other => other.level! >= (copy.clean ? copy.best : 2) && other.cents <= copy.cents).reduce((sum, other) => sum + other.weight, 0) < 1) return null;
    let places = 0;
    for (const other of shown.sort((a, b) => value(b) - value(a))) {
        places += other.weight;
        if (places >= (fill ? PICKS_WANTED : 1)) return copy.damaged || copy.most / copy.cents <= value(other) ? "beaten" : null;
    }
    return null;
}
export const settled = (...args: Parameters<typeof whySettled>) => whySettled(...args) !== null;

/** What the fifth best of these is worth for its price, or 0 while there are fewer: by this card's own prices, or by the usual steps between conditions. */
export function fifthValue(copies: Iterable<Rival>, by: "value" | "worth" = "value"): number {
    let places = 0;
    for (const { value, weight } of [...copies].map(copy => ({ value: (copy[by] ?? 0) / copy.cents, weight: copy.weight })).sort((a, b) => b.value - a.value)) if ((places += weight) >= PICKS_WANTED) return value;
    return 0;
}
/** How much looking at this copy is expected to improve the five, by how likely it is to beat the fifth of them and by how much. The five always
 * hold the best clean copy, so beating that one (`clean` is its worth for its price) counts too. */
export const expectedGain = (copy: Prospect, fifth: number, clean = Infinity) => copy.outcomes.reduce((sum, outcome) => {
    const value = outcome.worth / copy.cents;
    return sum + outcome.chance * (Math.max(0, value - fifth) + (isClean(outcome) ? Math.max(0, value - clean) : 0));
}, 0);

/** Whether the best this copy could turn out to be would beat the fifth of them, or the best clean one, all by the usual steps between conditions. */
export const couldGain = (copy: Prospect, fifth: number, clean: number) => copy.most / copy.cents > (copy.best >= 2 ? Math.min(fifth, clean) : fifth);
/** How likely this copy is to be one of the clean ones. */
export const cleanChance = (copy: Prospect) => copy.outcomes.reduce((sum, outcome) => sum + (isClean(outcome) ? outcome.chance : 0), 0);

/** A graded copy's price for what it is worth, to name the best one while a search still runs. */
export const priceForWorth = ({ cents, worth }: Rival) => worth ? cents / worth : Infinity;

/** The copies most likely to matter come first: those probably worth the most for their price. */
export const byProspect = (a: Prospect, b: Prospect): number => b.likely / b.cents - a.likely / a.cents || a.cents - b.cents;
