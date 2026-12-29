import { type CardSearchRequest, type SearchListing, matchesRawCondition } from "../../shared/card-search.ts";
import { sellerCeiling } from "../../shared/condition-wording.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import { hiddenInHolder } from "./cautious-grade.ts";
import { recommendable } from "./listing-condition.ts";
import { blamesReaderLogo } from "./listing-printing.ts";
import { sellerRulesOut, sellerSaysOutside, sellerSaysWithin } from "./strong-grade.ts";

// Which copies need the stronger AI's grade. There is no fixed number: a copy is graded while its grade could still change
// what the buyer is shown, and left alone once cheaper graded copies already match the best it could turn out to be.

/** The picks shown. Until this many graded copies can be shown, any copy that could be one of them matters. */
export const PICKS_WANTED = 5;
/** The most one step of condition is worth in the final ranking (raw-rank.ts), so a dearer copy that only might be cleaner stops mattering there. */
export const STEP_PREMIUM = 1.6;
/** A pick that costs this many times what a waiting copy probably offers for the money isn't good enough to stop looking. One
 * search showed played copies at $35 and $48 while others at $15 to $21 waited, settled by a single one at $11. */
const POOR_VALUE = 1.5;
/** After this many copies in a row that only might have been better and weren't, the search stops looking for one among the rest. */
export const DRY_STREAK = 12;

/** An unlabelled copy whose first grade is this low has never earned a strong grade of 5 or more: 0 of 24 graded both ways.
 * At WORN_GRADE it is graded only to fill up the picks, and at PLAYED_GRADE it counts as a played copy at best. */
const WORN_GRADE = 3, PLAYED_GRADE = 4;

/** 3 near mint or better, 2 lightly played, 1 played, 0 heavily worn or damaged. */
export type Level = 0 | 1 | 2 | 3;
export const gradeLevel = (grade: number): Level => grade >= 7 ? 3 : grade >= 6 ? 2 : grade >= 4 ? 1 : 0;

export interface Prospect {
    cents: number;
    /** The best condition the copy could plausibly turn out to have. */
    best: Level;
    /** The seller's title says so. In 69 copies graded both ways, titles foretold the strong grade far better than the first grade did. */
    claimed: boolean;
    /** The seller says it is worse than the search asks for, so it is graded only when little else is left. */
    lastResort: boolean;
    /** Its seller's words keep it out of this search whatever its photos show, so nothing is spent on it. */
    ruledOut?: boolean;
    /** Nothing but its photos could make it fit a search for one condition. */
    longShot: boolean;
    /** Its seller calls it lightly played, so it is shown as that at best however clean its photos are. */
    held?: boolean;
    /** Its title promises nothing, but its full check found it lightly played or better. Counting a first grade of 5 too cost
     * five cents more a search in replays, for no better best deals. */
    promising?: boolean;
    /** How many graded copies at least as good, for no more money, settle this one. */
    rivals: number;
}
/** `level` is null for a copy that can't be shown in this search. A weight under 1 is a copy whose grade isn't in yet. */
export interface Rival { cents: number; level: Level | null; weight: number }
/** When a copy was strongly graded and what was known about it at the start, kept with the search's record.
 * Times are performance.now(). No ready means it never got that far, no start that it was never graded, no level that no grade came back. */
export interface GradeStep extends Partial<Pick<Prospect, "best" | "claimed" | "promising" | "held" | "lastResort">> {
    ready?: number; start?: number; end?: number;
    cents: number;
    /** The first check's grade. */
    first?: number | null;
    /** The run of misses when it started. */
    dry?: number;
    level?: Level | null;
    /** Why it was left alone, and since when. Gone once it matters again. */
    skip?: { at: number; stage: "look" | "check" | "delivery" | "grade"; why: Settled };
    /** The lookup of a missing delivery cost. No start means it was never asked for. */
    delivery?: { ready: number; start?: number; end?: number; result?: "quoted" | "no-quote" | "price-changed" | "gone" | "failed" };
}
/** Its seller's words, a long run of misses, enough picks without a last resort, a copy that would only fill up the picks, or cheaper copies as good. */
export type Settled = "ruled-out" | "misses" | "picks-full" | "filler" | "beaten";

/** Searches for one condition only. In the others a cleaner copy is worth more, so the levels count. */
export const onlyOneCondition = (criteria: Pick<CardSearchRequest, "condition">) =>
    !["any", "exclude-damaged", "lightly-played-or-better", "moderately-played-or-better"].includes(criteria.condition ?? "any");

/** A first LP assessment can justify looking up shipping and getting a strong grade.
 * It is neither a seller claim nor a substitute for the final printing and condition checks. */
function supportedLP(review: ListingReview | undefined): boolean {
    const assessment = review?.conditionAssessment;
    if (!review || !assessment || review.reviewStage !== "condition" || review.reviewStatus !== "complete" ||
        review.conditionStatus !== "complete" || review.unresolvedFields?.length ||
        review.identityStatus !== "confirmed" || review.verdict !== "likely-match" || review.cautiousGrade ||
        !(review.awaitingDelivery || review.eligibleForComparison) || review.conditionConcerns?.length ||
        !matchesRawCondition("lightly-played", assessment) || !recommendable(review)) return false;
    const views = (side: "front" | "back") => assessment.findings
        .filter(f => f.area === side && f.severity !== "unassessable")
        .flatMap(f => f.photoIndices).filter(i => review.photos.some(p => p.index === i));
    const backs = views("back");
    return views("front").some(front => backs.some(back => front !== back));
}

/** What a copy could turn out to be, from its title and, once there is one, its full check. */
export function prospect(listing: Pick<SearchListing, "title" | "condition" | "images">, cents: number, criteria: Pick<CardSearchRequest, "condition" | "set">, review?: ListingReview): Prospect {
    const { title, condition } = listing, lastResort = sellerSaysOutside(title, condition, criteria);
    if (sellerRulesOut(title, condition, criteria)) return { cents, best: 0, claimed: false, lastResort: true, longShot: false, ruledOut: true, rivals: 1 };
    // One photo proves a heavily played copy at best, whatever the title says, so it only helps to fill up the picks.
    if (listing.images?.length === 1 && !["heavily-played", "damaged"].includes(criteria.condition ?? "any"))
        return { cents, best: 0, claimed: false, lastResort: true, longShot: onlyOneCondition(criteria), rivals: 1 };
    if (onlyOneCondition(criteria)) {
        // Every copy that fits a search for one condition is as good as the next. The others may still fit, whatever their titles say.
        const claimed = sellerSaysWithin(title, condition, criteria);
        if (!claimed && !lastResort && criteria.condition === "lightly-played" && supportedLP(review))
            return { cents, best: 3, claimed, lastResort, longShot: false, promising: true, rivals: PICKS_WANTED };
        return { cents, best: 3, claimed, lastResort, longShot: !claimed, rivals: PICKS_WANTED };
    }
    const word = sellerCeiling(title, condition), ceiling = word === "near-mint" ? null : word;
    if (ceiling && ceiling !== "lightly-played") return { cents, best: ceiling === "damaged" ? 0 : 1, claimed: false, lastResort: lastResort || ceiling === "damaged", longShot: false, rivals: 1 };
    const claimed = sellerSaysWithin(title, condition, { condition: "near-mint" });
    // A first grade that counted the printed e-Reader logo as damage says nothing, so the copy waits for the stronger one like any other.
    const assessment = review?.conditionAssessment;
    const first = assessment && criteria.set && blamesReaderLogo(assessment, criteria.set) ? undefined
        // A copy whose holder hides its wear, or with major wear and no grade, counts as played at best, like a low grade.
        : assessment?.grade ?? (review && (hiddenInHolder(review) || review.gradeOpen && assessment?.findings.some(item => item.severity === "major")) ? PLAYED_GRADE : undefined);
    if (!claimed && first && first <= PLAYED_GRADE) {
        const worn = first <= WORN_GRADE;
        return { cents, best: worn ? 0 : 1, claimed, lastResort: lastResort || worn, longShot: false, rivals: 1 };
    }
    return { cents, best: !ceiling && (claimed || (first ?? 0) >= 7) ? 3 : 2, claimed, lastResort, longShot: false, held: Boolean(ceiling), promising: !claimed && gradeLevel(first ?? 0) >= 2, rivals: 1 };
}

/** Whether a graded copy counts toward the dry streak: true for a miss, false for a find, null when its title already said what to expect. */
export function missed(copy: Prospect, graded: Rival): boolean | null {
    // One held to its seller's "lightly played" may be cleaner than it is shown, so it says nothing about the copies still to come.
    return copy.claimed || copy.lastResort || copy.best < 2 || copy.held && graded.level === copy.best ? null : (graded.level ?? -1) < copy.best;
}

/** A strongly graded copy as the others have to beat it. */
export function rival(review: ListingReview, cents: number, criteria: Pick<CardSearchRequest, "condition">): Rival {
    const assessment = review.conditionAssessment, fits = Boolean(assessment?.grade) && matchesRawCondition(criteria.condition, assessment);
    const level = !fits ? null : onlyOneCondition(criteria) ? 3 : gradeLevel(assessment!.grade!);
    return { cents, level, weight: 1 };
}

/** What a copy whose grade isn't in yet will probably come to. */
export function expected(copy: Prospect, weight: number): Rival {
    return { cents: copy.cents, level: copy.claimed ? copy.best : copy.best === 3 ? null : Math.max(0, copy.best - 1) as Level, weight };
}

/** Why no grade this copy could get would change the picks, going by the copies graded so far, or null while one could.
 * Without `fill`, a copy that could only make up the number of picks counts as settled too. */
export function whySettled(copy: Prospect, graded: Iterable<Rival>, dry = 0, fill = true): Settled | null {
    if (copy.ruledOut) return "ruled-out";
    const rivals = [...graded];
    // A $232 played Lugia settled a promising one at $390, and the best deal became a $487 copy no better than that one might be.
    if (copy.promising && !copy.lastResort) {
        const asGood = rivals.filter(other => other.level !== null && other.level >= copy.best);
        if (asGood.length && asGood.every(other => other.cents > copy.cents)) return null;
    }
    let shown = 0, fair = 0, better = 0, usual = 0, cheaper = 0;
    /** The least a miss usually comes to: a copy that might have been clean often turns out played, not only lightly played. */
    const miss = Math.min(copy.best - 1, 1);
    /** What the copy will probably come to: what its title says, or a step less than the best it could be. */
    const likely = copy.claimed || copy.best < 2 ? copy.best : copy.best - 1;
    for (const other of rivals) {
        if (other.level === null) continue;
        shown += other.weight;
        if (other.level > 0 && other.cents <= copy.cents * POOR_VALUE * STEP_PREMIUM ** (other.level - likely)) fair += other.weight;
        // A copy sold as clean is worth finding at any price until clean ones that cost less are known.
        const premium = other.level >= copy.best ? 1 : copy.claimed ? Infinity : STEP_PREMIUM ** (copy.best - other.level);
        if (other.cents * premium <= copy.cents) better += other.weight;
        if (other.level >= miss && other.level < copy.best) usual += other.weight;
        if (other.level >= miss && other.cents <= copy.cents) cheaper += other.weight;
    }
    // A long run of misses says this copy probably misses too. Where such misses can still be picks, it matters if it costs less than those found.
    if (!copy.claimed && dry >= (copy.longShot || fair >= PICKS_WANTED ? DRY_STREAK : 2 * DRY_STREAK) && (copy.longShot || !usual || cheaper >= 1)) return "misses";
    if (copy.lastResort) return !fill ? "filler" : shown >= PICKS_WANTED ? "picks-full" : null;
    return (!fill || fair >= PICKS_WANTED) && better >= copy.rivals ? "beaten" : null;
}
export const settled = (...args: Parameters<typeof whySettled>) => whySettled(...args) !== null;

/** Whether this copy could be the best deal: its title or its full check says it is lightly played or better, and every graded copy as good costs more. */
export const couldLead = (copy: Prospect, graded: Iterable<Rival>) => !copy.lastResort && (copy.claimed || Boolean(copy.promising)) &&
    [...graded].every(other => other.level === null || other.level < copy.best || other.cents > copy.cents);

/** A graded copy's price for its condition, to name the best one while a search still runs. The finished search compares them more
 * carefully. In three live searches on December 25 this named the same copy among those compared. */
export const priceForGrade = (cents: number, grade: number) => cents / STEP_PREMIUM ** gradeLevel(grade) / 1.1 ** Math.max(0, grade - 7);

/** The copies most likely to matter come first: a fair price for the condition they probably have. */
export function byProspect(a: Prospect, b: Prospect, criteria: Pick<CardSearchRequest, "condition">): number {
    const broad = !onlyOneCondition(criteria);
    const worth = (copy: Prospect) => copy.cents / STEP_PREMIUM ** (broad ? copy.claimed ? copy.best : copy.best - 1 : 0);
    const priority = (copy: Prospect) => Number(copy.claimed || Boolean(copy.promising));
    return Number(a.lastResort) - Number(b.lastResort) || (broad ? 0 : priority(b) - priority(a)) || worth(a) - worth(b) || a.cents - b.cents;
}
