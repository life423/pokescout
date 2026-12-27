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
import { likelyWorth, limited, type Kind } from "./likely-worth.ts";
import { blamesReaderLogo } from "./listing-printing.ts";
import { sellerRulesOut, sellerSaysWithin } from "./strong-grade.ts";

// Which copies need photo checks, a delivery cost and the stronger AI's grade. There is no fixed number. A copy is left alone
// only when the most it could be worth for its price can't reach the fifth place, whatever its photos show. Before December 26
// fixed rules decided this, and they dropped the copy a careful shopper bought, unopened, in two of two searches.

/** The most a strong grade could make a copy worth, with no wear found anywhere, on the scale the final order uses. */
const mostWorth = (grade: number, limit: Kind, modern: boolean) => limited(copyChances({ grade, cgcGrade: Math.min(10, grade + 0.5), findings: [] }), limit)
    .reduce((sum, chance, index) => sum + chance * (modern ? MODERN_STEP : CONDITION_STEP)[CONDITION_CODES[index]!], 0);

/** The picks shown. Until this many graded copies can be shown, any copy matters. */
export const PICKS_WANTED = 5;
/** What the strong grade made of each first grade, 1 to 10, in 1,905 copies graded both ways since December 22: its average, and the grade
 * that 19 of 20 stayed within. A low grade is wrong about one time in twenty, so it limits a copy only where
 * the check also names major wear. From 5 up it limits nothing. */
const AFTER_FIRST = { usual: [1, 1.8, 2.9, 3.6, 4.6, 6.3, 8, 8.2, 8.8, 8.8], highest: [1, 3, 4, 5, 10, 10, 10, 10, 10, 10] };
/** The strong grade copies usually get, by what their sellers call them: 996 graded copies in 60 searches. */
const USUAL_GRADE = { older: { claimed: 6, none: 4, "near-mint": 6, "lightly-played": 4.5, "moderately-played": 4, "heavily-played": 2.5, damaged: 1 },
    modern: { claimed: 8, none: 8, "near-mint": 8, "lightly-played": 7, "moderately-played": 4, "heavily-played": 4, damaged: 1 } };

/** 3 near mint or better, 2 lightly played, 1 played, 0 heavily worn or damaged. */
export type Level = 0 | 1 | 2 | 3;
export const gradeLevel = (grade: number): Level => grade >= 7 ? 3 : grade >= 6 ? 2 : grade >= 4 ? 1 : 0;
const KIND_LEVEL: Record<Kind, Level> = { "near-mint": 3, "lightly-played": 2, "moderately-played": 1, "heavily-played": 0, damaged: 0 };

export interface Prospect {
    cents: number;
    /** The most the copy could be worth, whatever its photos show, as a share of a near mint one. */
    most: number;
    /** What it is probably worth, which only sets the order of the work. */
    likely: number;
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
    /** The lookup of a missing delivery cost. No start means it was never asked for. */
    delivery?: { ready: number; start?: number; end?: number; result?: "quoted" | "no-quote" | "price-changed" | "gone" | "failed" };
}
/** Its seller's words, or five graded copies worth more for their price than it could be. */
export type Settled = "ruled-out" | "beaten";

type Wanted = Pick<CardSearchRequest, "condition" | "set">;
/** Searches for one condition only, where every copy that fits is worth the same. In the others a cleaner copy is worth more. */
export const onlyOneCondition = (criteria: Pick<CardSearchRequest, "condition">) =>
    !["any", "exclude-damaged", "lightly-played-or-better", "moderately-played-or-better"].includes(criteria.condition ?? "any");

/** What a copy could turn out to be, from its title and, once there is one, its full check. */
export function prospect(listing: Pick<SearchListing, "title" | "condition" | "images">, cents: number, criteria: Wanted, review?: ListingReview): Prospect {
    const { title, condition } = listing, modern = isModernSet(criteria.set ?? "");
    if (sellerRulesOut(title, condition, criteria)) return { cents, most: 0, likely: 0, best: 0, claimed: false, ruledOut: true };
    // Every copy that fits a search for one condition is as good as the next. The others may still fit, whatever their titles say.
    if (onlyOneCondition(criteria)) return { cents, most: 1, likely: 1, best: 3, claimed: sellerSaysWithin(title, condition, criteria) };
    const word = sellerCeiling(title, condition), claimed = sellerSaysWithin(title, condition, { condition: "near-mint" });
    const assessment = review?.conditionAssessment;
    // A first grade that counted the printed e-Reader logo as damage says nothing.
    const first = assessment && !(criteria.set && blamesReaderLogo(assessment, criteria.set)) ? assessment.grade : null;
    /** The lowest of these is the most the copy can be. One photo proves a heavily played copy at best, and wear that a holder hides a played one. */
    const limits: (Kind | null)[] = [word, listing.images?.length === 1 ? "heavily-played" : null, sellerDisclosesCardCrease([title]) ? "moderately-played" : null,
        !claimed && review && hiddenInHolder(review) ? "moderately-played" : null];
    const limit = limits.reduce<Kind>((low, next) => next && (KIND_ORDER.indexOf(next) > KIND_ORDER.indexOf(low)) ? next : low, "near-mint");
    const usual = USUAL_GRADE[modern ? "modern" : "older"];
    // A seller who calls the copy near mint may be right where one small photo misled the first check.
    const worn = assessment?.findings?.some(finding => finding.severity === "major" && finding.photoIndices.length > 0);
    const highest = first && !claimed && worn ? AFTER_FIRST.highest[Math.round(first) - 1]! : 10;
    return { cents, most: mostWorth(highest, limit, modern), likely: likelyWorth(first ? AFTER_FIRST.usual[Math.round(first) - 1]! : claimed ? usual.claimed : usual[word ?? "none"], limit, modern),
        best: Math.min(KIND_LEVEL[limit], gradeLevel(highest)) as Level, claimed, ...(limit === "damaged" && { damaged: true }), promising: !claimed && gradeLevel(first ?? 0) >= 2 };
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

/** Whether this copy could be the best deal: no graded copy is worth as much for its price as this one could be. */
export const couldLead = (copy: Prospect, graded: Iterable<Rival>) => !copy.ruledOut && (copy.claimed || Boolean(copy.promising)) &&
    [...graded].every(other => other.worth === null || other.worth / other.cents < copy.most / copy.cents);

/** A graded copy's price for what it is worth, to name the best one while a search still runs. */
export const priceForWorth = ({ cents, worth }: Rival) => worth ? cents / worth : Infinity;

/** The copies most likely to matter come first: those probably worth the most for their price. */
export function byProspect(a: Prospect, b: Prospect, criteria: Pick<CardSearchRequest, "condition">): number {
    return (onlyOneCondition(criteria) ? Number(b.claimed) - Number(a.claimed) : 0) || b.likely / b.cents - a.likely / a.cents || a.cents - b.cents;
}
