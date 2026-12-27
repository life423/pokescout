import { type CardSearchRequest, type SearchListing, matchesRawCondition } from "../../shared/card-search.ts";
import { sellerCeiling } from "../../shared/condition-wording.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import { CONDITION_CODES } from "../../shared/photo-grade.ts";
import { CONDITION_STEP, MODERN_STEP } from "../../shared/pokescout-price.ts";
import { isModernSet } from "../../shared/sets.ts";
import { sellerDisclosesCardCrease } from "../ebay/card-damage.ts";
import { hiddenInHolder } from "./cautious-grade.ts";
import { scoreCopy, sound } from "./final-order.ts";
import { copyChances } from "./copy-chances.ts";
import { limited, type Kind } from "./likely-worth.ts";
import { blamesReaderLogo } from "./listing-printing.ts";
import { sellerRulesOut, sellerSaysWithin } from "./strong-grade.ts";

// Which copies need photo checks, a delivery cost and the stronger AI's grade. There is no fixed number. A copy is left alone
// only when the most it could be worth for its price can't reach the fifth place, whatever its photos show. Before December 26
// fixed rules decided this, and they dropped the copy a careful shopper bought, unopened, in two of two searches.

/** What a strong grade makes a copy worth on the scale of the final order, with the same wear on its back, edges and corners. */
const worthAt = (grade: number, limit: Kind, modern: boolean, severity: "none-visible" | "trace" | "minor" | "moderate") => limited(copyChances({ grade, cgcGrade: Math.min(10, grade + 0.5),
    findings: (["back", "edges", "corners"] as const).map(area => ({ area, severity, detail: "", photoIndices: [1] })) }), limit)
    .reduce((sum, chance, index) => sum + chance * (modern ? MODERN_STEP : CONDITION_STEP)[CONDITION_CODES[index]!], 0);
/** What a copy could turn out to be worth, and how likely each of those is. A grade under 3 is never shown above a sound copy, so it is worth nothing here. */
function outcomes(first: number, limit: Kind, modern: boolean): Outcome[] {
    const counts = AFTER_FIRST[Math.min(first, AFTER_FIRST.length) - 1]!, all = counts.reduce((sum, count) => sum + count, 0);
    return counts.map((count, index) => ({ chance: count / all, clean: index >= 5 && KIND_LEVEL[limit] >= 2, worth: index < 2 || limit === "damaged" ? 0 : worthAt(index + 1, limit, modern, index >= 8 ? "trace" : index >= 5 ? "minor" : "moderate") }));
}

/** The picks shown. Until this many graded copies can be shown, any copy matters. */
export const PICKS_WANTED = 5;
/** What the strong grade made of each first grade, 1 to 9, in 1,905 copies graded both ways since December 22: how many got each grade, 1 to 10. */
const AFTER_FIRST = [[10, 0, 0, 0, 0, 0, 0, 0, 0, 0], [29, 38, 3, 2, 0, 1, 0, 0, 0, 0], [2, 22, 13, 8, 0, 0, 0, 0, 2, 0], [1, 27, 31, 85, 6, 1, 1, 2, 2, 0], [2, 36, 102, 656, 75, 80, 33, 74, 27, 2],
    [0, 2, 15, 112, 3, 74, 31, 92, 58, 5], [0, 0, 0, 5, 1, 8, 3, 24, 38, 2], [0, 0, 0, 3, 0, 2, 1, 5, 18, 2], [0, 0, 0, 0, 0, 2, 0, 4, 17, 5]];
/** The grade that 19 of 20 of them stayed within. A low first grade is wrong about one time in twenty, so it limits a copy only where
 * the check also names major wear. From 5 up it limits nothing. */
const HIGHEST = [1, 3, 4, 5, 10, 10, 10, 10, 10, 10];
/** The strong grade copies usually get, by what their sellers call them: 996 graded copies in 60 searches. */
const USUAL_GRADE = { older: { claimed: 6, none: 4, "near-mint": 6, "lightly-played": 4.5, "moderately-played": 4, "heavily-played": 2.5, damaged: 1 },
    modern: { claimed: 8, none: 8, "near-mint": 8, "lightly-played": 7, "moderately-played": 4, "heavily-played": 4, damaged: 1 } };

/** 3 near mint or better, 2 lightly played, 1 played, 0 heavily worn or damaged. */
export type Level = 0 | 1 | 2 | 3;
export const gradeLevel = (grade: number): Level => grade >= 7 ? 3 : grade >= 6 ? 2 : grade >= 4 ? 1 : 0;
const KIND_LEVEL: Record<Kind, Level> = { "near-mint": 3, "lightly-played": 2, "moderately-played": 1, "heavily-played": 0, damaged: 0 };

export interface Outcome { chance: number; worth: number; /** Lightly played or better. */ clean: boolean }
export interface Prospect {
    cents: number;
    /** The most the copy could be worth, whatever its photos show, as a share of a near mint one. */
    most: number;
    /** What it is probably worth, which only sets the order of the work. */
    likely: number;
    /** Everything it could turn out to be worth. Left out in a search for one condition, where every copy that fits is worth the same. */
    outcomes?: Outcome[];
    /** The best condition the copy could turn out to have. */
    best: Level;
    /** The seller's title says it is clean, or that it is in the one condition searched for. */
    claimed: boolean;
    /** Its title promises nothing, but its full check found it lightly played or better. */
    promising?: boolean;
    /** Damaged by its seller's own word. The picks show such a copy only below every sound one. */
    damaged?: boolean;
    /** Its seller's words keep it out of this search whatever its photos show, so nothing is spent on it. */
    ruledOut?: boolean;
}
/** `worth` and `level` are null for a copy that can't be shown in this search, or only below every sound one. A weight under 1 is a copy whose grade isn't in yet. */
export interface Rival { cents: number; worth: number | null; level: Level | null; weight: number }
/** When a copy was strongly graded and what was known about it at the start, kept with the search's record.
 * Times are performance.now(). No ready means it never got that far, no start that it was never graded, no level that no grade came back. */
export interface GradeStep extends Partial<Pick<Prospect, "best" | "claimed" | "promising" | "most" | "likely">> {
    ready?: number; start?: number; end?: number;
    cents: number;
    /** The first check's grade. */
    first?: number | null;
    level?: Level | null;
    /** Why it was left alone, and since when. Gone once it matters again. */
    skip?: { at: number; stage: "look" | "check" | "delivery" | "grade"; why: Settled };
    /** The lookup of a missing delivery cost. No start means it was never asked for, "no-calls" that eBay was never reached. */
    delivery?: { ready: number; start?: number; end?: number; result?: "quoted" | "no-quote" | "price-changed" | "gone" | "failed" | "no-calls" };
}
/** Its seller's words, or five graded copies worth more for their price than it could be. */
export type Settled = "ruled-out" | "beaten";

type Wanted = Pick<CardSearchRequest, "condition" | "set">;
/** Searches for one condition only, where every copy that fits is worth the same. In the others a cleaner copy is worth more. */
export const onlyOneCondition = (criteria: Pick<CardSearchRequest, "condition">) =>
    !["any", "exclude-damaged", "lightly-played-or-better", "moderately-played-or-better"].includes(criteria.condition ?? "any");

/** What a copy could turn out to be, from its title and, once there is one, its full check. */
export function prospect(listing: Pick<SearchListing, "title" | "condition">, cents: number, criteria: Wanted, review?: ListingReview): Prospect {
    const { title, condition } = listing, modern = isModernSet(criteria.set ?? "");
    if (sellerRulesOut(title, condition, criteria)) return { cents, most: 0, likely: 0, best: 0, claimed: false, ruledOut: true };
    // Every copy that fits a search for one condition is as good as the next. The others may still fit, whatever their titles say.
    if (onlyOneCondition(criteria)) return { cents, most: 1, likely: 1, best: 3, claimed: sellerSaysWithin(title, condition, criteria) };
    const word = sellerCeiling(title, condition), claimed = sellerSaysWithin(title, condition, { condition: "near-mint" });
    const assessment = review?.conditionAssessment;
    // A first grade that counted the printed e-Reader logo as damage says nothing.
    const first = assessment && !(criteria.set && blamesReaderLogo(assessment, criteria.set)) ? assessment.grade : null;
    /** The lowest of these is the most the copy can be. Wear that a holder hides proves a played copy at best. */
    const limits: (Kind | null)[] = [word, sellerDisclosesCardCrease([title]) ? "moderately-played" : null,
        !claimed && review && hiddenInHolder(review) ? "moderately-played" : null];
    const limit = limits.reduce<Kind>((low, next) => next && (KIND_ORDER.indexOf(next) > KIND_ORDER.indexOf(low)) ? next : low, "near-mint");
    const usual = USUAL_GRADE[modern ? "modern" : "older"];
    // A seller who calls the copy near mint may be right where one small photo misled the first check.
    const worn = assessment?.findings?.some(finding => finding.severity === "major" && finding.photoIndices.length > 0);
    const highest = first && !claimed && worn ? HIGHEST[Math.round(first) - 1]! : 10;
    // Before its full check, a copy is expected to do like those whose first grade led to the usual grade for its seller's words.
    const like = first ? Math.max(1, Math.round(first)) : firstGradeFor(claimed ? usual.claimed : usual[word ?? "none"]), each = outcomes(like, limit, modern);
    return { cents, most: worthAt(highest, limit, modern, "none-visible"), likely: each.reduce((sum, { chance, worth }) => sum + chance * worth, 0), outcomes: each,
        best: Math.min(KIND_LEVEL[limit], gradeLevel(highest)) as Level, claimed, ...(limit === "damaged" && { damaged: true }), promising: !claimed && gradeLevel(first ?? 0) >= 2 };
}
/** The first grade whose strong grades come to this on average. */
function firstGradeFor(grade: number): number {
    const off = AFTER_FIRST.map(counts => Math.abs(counts.reduce((sum, count, index) => sum + count * (index + 1), 0) / counts.reduce((sum, count) => sum + count, 0) - grade));
    return off.indexOf(Math.min(...off)) + 1;
}
const KIND_ORDER: Kind[] = ["near-mint", "lightly-played", "moderately-played", "heavily-played", "damaged"];

/** A strongly graded copy as the others have to beat it, valued as the final order values it. */
export function rival(listing: Pick<SearchListing, "id" | "title" | "condition">, review: ListingReview, cents: number, criteria: Wanted): Rival {
    const assessment = review.conditionAssessment, one = onlyOneCondition(criteria);
    if (!assessment?.grade || !matchesRawCondition(criteria.condition, assessment)) return { cents, worth: null, level: null, weight: 1 };
    if (one) return { cents, weight: 1, level: 3, worth: 1 };
    const offer = { details: { id: listing.id, title: listing.title, cardCondition: listing.condition, conditionNotes: [] }, review: { ...review, refreshedTerms: { ...review.refreshedTerms!, total: cents / 100 } } };
    if (!sound(offer)) return { cents, worth: null, level: null, weight: 1 };
    return { cents, weight: 1, level: gradeLevel(assessment.grade), worth: scoreCopy(offer, isModernSet(criteria.set ?? "") ? MODERN_STEP : CONDITION_STEP, 0).value };
}

/** What a copy whose grade isn't in yet will probably come to. */
export function expected(copy: Prospect, weight: number, criteria: Pick<CardSearchRequest, "condition">): Rival {
    const shown = !onlyOneCondition(criteria) || copy.claimed;
    return { cents: copy.cents, weight, worth: shown ? copy.likely : null, level: shown ? copy.claimed ? copy.best : Math.max(0, copy.best - 1) as Level : null };
}

/** Why no grade this copy could get would change the picks, going by the copies graded so far, or null while one could.
 * Without `fill`, a copy that could fill up the picks but not lead them counts as settled too. */
export function whySettled(copy: Prospect, graded: Iterable<Rival>, fill = true): Settled | null {
    if (copy.ruledOut) return "ruled-out";
    const shown = [...graded].filter(other => other.worth !== null), value = (other: Rival) => other.worth! / other.cents;
    // The five always hold the best clean copy. One sold as clean may be it until one as good costs no more, and one that looked clean
    // in its full check while every copy known to be as good costs more.
    if (copy.best >= 2 && (copy.claimed || copy.promising)) {
        const asGood = shown.filter(other => other.level! >= copy.best), cheaper = asGood.filter(other => other.cents <= copy.cents).reduce((sum, other) => sum + other.weight, 0);
        if (cheaper < 1 && (copy.claimed || asGood.length)) return null;
    }
    let places = 0;
    for (const other of shown.sort((a, b) => value(b) - value(a))) {
        places += other.weight;
        if (places >= (fill ? PICKS_WANTED : 1)) return copy.damaged || copy.most / copy.cents <= value(other) ? "beaten" : null;
    }
    return null;
}
export const settled = (...args: Parameters<typeof whySettled>) => whySettled(...args) !== null;

/** What the fifth best of these is worth for its price, or 0 while there are fewer. */
export function fifthValue(copies: Iterable<Rival>): number {
    let places = 0;
    for (const { value, weight } of [...copies].map(copy => ({ value: (copy.worth ?? 0) / copy.cents, weight: copy.weight })).sort((a, b) => b.value - a.value)) if ((places += weight) >= PICKS_WANTED) return value;
    return 0;
}
/** How much looking at this copy is expected to improve the five, by how likely it is to beat the fifth of them and by how much. The five always
 * hold the best clean copy, so beating that one (`clean` is its worth for its price) counts too. */
export const expectedGain = (copy: Prospect, fifth: number, clean = Infinity) => (copy.outcomes ?? []).reduce((sum, outcome) => {
    const value = outcome.worth / copy.cents;
    return sum + outcome.chance * (Math.max(0, value - fifth) + (outcome.clean ? Math.max(0, value - clean) : 0));
}, 0);

/** Whether the best this copy could turn out to be would beat the fifth of them, or the best clean one. */
export const couldGain = (copy: Prospect, fifth: number, clean: number) => copy.most / copy.cents > (copy.best >= 2 ? Math.min(fifth, clean) : fifth);
/** How likely this copy is to be one of the clean ones. */
export const cleanChance = (copy: Prospect) => (copy.outcomes ?? []).reduce((sum, { clean, chance }) => sum + (clean ? chance : 0), 0);

/** A graded copy's price for what it is worth, to name the best one while a search still runs. */
export const priceForWorth = ({ cents, worth }: Rival) => worth ? cents / worth : Infinity;

/** The copies most likely to matter come first: those probably worth the most for their price. */
export function byProspect(a: Prospect, b: Prospect, criteria: Pick<CardSearchRequest, "condition">): number {
    return (onlyOneCondition(criteria) ? Number(b.claimed) - Number(a.claimed) : 0) || b.likely / b.cents - a.likely / a.cents || a.cents - b.cents;
}
