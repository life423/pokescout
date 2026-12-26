import { type CardSearchRequest, type SearchListing, matchesRawCondition } from "../../shared/card-search.ts";
import { sellerCeiling, sellerCondition, sellerPlayWords } from "../../shared/condition-wording.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import { GRADE_PREMIUM } from "./grade-premium.ts";
import { hiddenInHolder } from "./cautious-grade.ts";
import { blamesReaderLogo } from "./listing-printing.ts";
import { sellerRulesOut, sellerSaysOutside, sellerSaysWithin } from "./strong-grade.ts";

// Which copies need the stronger AI's grade. There is no fixed number: a copy is graded while its grade could still change
// what the buyer is shown, and left alone once cheaper graded copies already match the best it could turn out to be.

/** The picks shown. Until this many graded copies can be shown, any copy that could be one of them matters. */
export const PICKS_WANTED = 5;
/** The most one step of condition is worth in the final ranking (raw-rank.ts), so a dearer copy that only might be cleaner stops mattering there.
 * It stands in where too few copies of the card have sold to say. */
export const STEP_PREMIUM = 1.6;
/** A pick that costs this many times what a waiting copy probably offers for the money isn't good enough to stop looking. One
 * search showed played copies at $35 and $48 while others at $15 to $21 waited, settled by a single one at $11. */
const POOR_VALUE = 1.5;
/** After this many copies in a row that only might have been better and weren't, the search stops looking for one among the rest. */
export const DRY_STREAK = 12;

/** An unlabelled copy whose first grade is this low has never earned a strong grade of 5 or more: 0 of 24 graded both ways.
 * At WORN_GRADE it is graded only to fill up the picks, and at PLAYED_GRADE it counts as a played copy at best. */
const WORN_GRADE = 3, PLAYED_GRADE = 4;
/** An unlabelled copy with at least this first grade may well be near mint: of 182 graded both ways, 47 came to 7 or more,
 * and 1 of 36 with a lower one did. In 113 replayed searches grading these found the cheapest clean copy 7 to 16% more often. */
const HOPEFUL_GRADE = 5;
/** A copy that may be clean can earn this much. Among near mint copies the final ranking pays GRADE_PREMIUM for each grade, so
 * a cheaper one graded 7 doesn't settle a slightly dearer one that could be a 9. */
const HOPED_GRADE = 9;

/** 3 near mint or better, 2 lightly played, 1 played, 0 heavily worn or damaged. */
export type Level = 0 | 1 | 2 | 3;
/** Cents the searched card sells for in each condition, where enough copies have sold (condition-worth.ts). */
export type Worth = Partial<Record<ConditionCode, number>>;
const LEVEL_CODE = ["HP", "MP", "LP", "NM"] as const;
/** What a copy at this level is worth beside the card's other levels. One without enough sales is placed from the nearest that has them. */
const worthAt = (level: Level, worth: Worth) => {
    const near = ([0, 1, 2, 3] as const).filter(known => worth[LEVEL_CODE[known]]).sort((a, b) => Math.abs(a - level) - Math.abs(b - level))[0];
    return near === undefined ? STEP_PREMIUM ** level : worth[LEVEL_CODE[near]]! * STEP_PREMIUM ** (level - near);
};
/** How many times the price of a copy at one level this card fetches at another. */
const premium = (level: Level, over: Level, worth: Worth) => worthAt(level, worth) / worthAt(over, worth);
export const gradeLevel = (grade: number): Level => grade >= 7 ? 3 : grade >= 6 ? 2 : grade >= 4 ? 1 : 0;

export interface Prospect {
    cents: number;
    /** The best condition the copy could plausibly turn out to have. */
    best: Level;
    /** The seller's title says so. In 69 copies graded both ways, titles foretold the strong grade far better than the first grade did. */
    claimed: boolean;
    /** The seller says it is worse than the search asks for, so it is graded only when little else is left. */
    lastResort: boolean;
    /** What its seller calls it doesn't fit this search, so it would be shown only if nothing else does. */
    unlikely?: boolean;
    /** Its full check found it played, in a search for clean copies: it takes its turn after the others, and nothing else changes. */
    late?: boolean;
    /** Its seller's words keep it out of this search whatever its photos show, so nothing is spent on it. */
    ruledOut?: boolean;
    /** Nothing but its photos could make it fit a search for one condition. */
    longShot: boolean;
    /** Its title promises nothing, but its full check found it lightly played or better. Counting a first grade of 5 too cost
     * five cents more a search in replays, for no better best deals. */
    promising?: boolean;
    /** Only a middling first grade says it may be clean, so a lightly played one is no miss, and is as good as it promised. */
    hoped?: boolean;
    /** Nobody has looked closely yet, and its title promises nothing. It could still be clean, but a long run of misses says it isn't. */
    unproven?: boolean;
    /** How many graded copies at least as good, for no more money, settle this one. */
    rivals: number;
}
/** `level` is null for a copy that can't be shown in this search. A weight under 1 is a copy whose grade isn't in yet.
 * `grade` is a near mint copy's own: a dearer one can still be the better buy when it could earn a higher one. */
export interface Rival { cents: number; level: Level | null; weight: number; grade?: number }

/** Searches for one condition only. In the others a cleaner copy is worth more, so the levels count. */
export const onlyOneCondition = (criteria: Pick<CardSearchRequest, "condition">) =>
    !["any", "exclude-damaged", "lightly-played-or-better", "moderately-played-or-better"].includes(criteria.condition ?? "any");

const CLEAN_ONLY: string[] = ["mint", "near-mint", "mint-or-near-mint"];

/** The best condition the seller's words allow: 3 when they say near mint or nothing. */
function levelSaid(title: string, condition?: string | null): Level {
    const said = sellerCondition(title, condition);
    return said === null ? 3 : said === "LP" ? 2 : said === "MP" ? 1 : 0;
}

/** What a copy could turn out to be, from its title and, once there is one, its full check. */
export function prospect(listing: Pick<SearchListing, "title" | "condition" | "images">, cents: number, criteria: Pick<CardSearchRequest, "condition" | "set">, review?: ListingReview): Prospect {
    const { title, condition } = listing, lastResort = sellerSaysOutside(title, condition, criteria);
    if (sellerRulesOut(title, condition, criteria)) return { cents, best: 0, claimed: false, lastResort: true, longShot: false, ruledOut: true, rivals: 1 };
    // One photo proves a heavily played copy at best, whatever the title says, so it only helps to fill up the picks.
    if (listing.images?.length === 1 && !["heavily-played", "damaged"].includes(criteria.condition ?? "any"))
        return { cents, best: 0, claimed: false, lastResort: true, longShot: onlyOneCondition(criteria), rivals: 1 };
    const ceiling = sellerCeiling(title, condition);
    // A first grade that counted the printed e-Reader logo as damage says nothing, so the copy waits for the stronger one like any other.
    const assessment = review?.conditionAssessment;
    const first = assessment && criteria.set && blamesReaderLogo(assessment, criteria.set) ? undefined
        // A copy whose holder hides its wear, or with major wear and no grade, counts as played at best, like a low grade.
        : assessment?.grade ?? (review && (hiddenInHolder(review) || review.gradeOpen && assessment?.findings.some(item => item.severity === "major")) ? PLAYED_GRADE : undefined);
    const looksClean = (first ?? 0) >= HOPEFUL_GRADE && !sellerPlayWords(title, condition);
    if (onlyOneCondition(criteria)) {
        // Every copy that fits a search for one condition is as good as the next. The others may still fit, whatever their titles say.
        const claimed = sellerSaysWithin(title, condition, criteria), clean = CLEAN_ONLY.includes(criteria.condition!);
        // For a clean copy the full check says which of the others are worth a look, and which are only that when little else is left.
        const hopeful = clean && !claimed && looksClean, played = clean && !claimed && first != null && first <= PLAYED_GRADE;
        const worse = clean && Boolean(sellerPlayWords(title, condition));
        return { cents, best: 3, claimed, lastResort: lastResort || worse, unlikely: lastResort || worse, late: played, longShot: !claimed && !hopeful, rivals: PICKS_WANTED };
    }
    if (ceiling) return { cents, best: ceiling === "damaged" ? 0 : 1, claimed: false, lastResort: lastResort || ceiling === "damaged", longShot: false, rivals: 1 };
    // A copy is priced as its seller calls it when that is worse, so it can't turn out better than that.
    const claimed = sellerSaysWithin(title, condition, { condition: "near-mint" }), said = levelSaid(title, condition);
    if (!claimed && first && first <= PLAYED_GRADE) {
        const worn = first <= WORN_GRADE;
        return { cents, best: worn ? 0 : Math.min(1, said) as Level, claimed, lastResort: lastResort || worn, longShot: false, rivals: 1 };
    }
    const unproven = !claimed && first == null && assessment?.grade !== null && !sellerPlayWords(title, condition);
    return { cents, best: Math.min(said, claimed || looksClean || (first ?? 0) >= 7 || unproven ? 3 : 2) as Level, unproven, claimed, lastResort, unlikely: lastResort, longShot: false,
        promising: !claimed && gradeLevel(first ?? 0) >= 2 && said >= 2, hoped: !claimed && looksClean && first! < 7, rivals: 1 };
}

/** The best it can be said to promise. */
const promise = (copy: Prospect) => copy.hoped || copy.unproven ? 2 : copy.best;

/** The seller's words or the first grade say this copy could be near mint. */
export const mayBeClean = (copy: Prospect) => copy.best === 3 && !copy.unproven && !copy.longShot && !copy.lastResort;

/** Whether a graded copy counts toward the dry streak: true for a miss, false for a find, null when its title already said what to expect. */
export function missed(copy: Prospect, graded: Rival): boolean | null {
    return copy.claimed || copy.lastResort || copy.best < 2 ? null : (graded.level ?? -1) < promise(copy);
}

/** A strongly graded copy as the others have to beat it. It can be picked at its grade, but one whose own seller calls it worse
 * settles the others only at the seller's word: a $3.10 Kangaskhan sold as MP and graded 7 ended the look at every dearer copy. */
export function rival(review: ListingReview, cents: number, criteria: Pick<CardSearchRequest, "condition">, listing?: Pick<SearchListing, "title" | "condition">): Rival {
    const assessment = review.conditionAssessment, fits = Boolean(assessment?.grade) && matchesRawCondition(criteria.condition, assessment);
    const level = !fits ? null : onlyOneCondition(criteria) ? 3 : gradeLevel(assessment!.grade!);
    const said = listing ? levelSaid(listing.title, listing.condition) : 3;
    if (level !== null && level > said && !onlyOneCondition(criteria)) return { cents, level: said, weight: 1 };
    if (level !== null && said < 3 && CLEAN_ONLY.includes(criteria.condition!)) return { cents, level: null, weight: 1 };
    return { cents, level, weight: 1, ...(level === 3 && !onlyOneCondition(criteria) && { grade: assessment!.grade! }) };
}

/** What a copy whose grade isn't in yet will probably come to. */
export function expected(copy: Prospect, weight: number): Rival {
    return { cents: copy.cents, level: copy.claimed ? copy.best : copy.best === 3 ? null : Math.max(0, copy.best - 1) as Level, weight };
}

/** No grade this copy could get would change the picks, going by the copies graded so far.
 * Without `fill`, a copy that could only make up the number of picks counts as settled too. */
export function settled(copy: Prospect, graded: Iterable<Rival>, dry = 0, fill = true, worth: Worth = {}): boolean {
    if (copy.ruledOut) return true;
    const rivals = [...graded];
    // A $232 played Lugia settled a promising one at $390, and the best deal became a $487 copy no better than that one might be.
    if (copy.promising && !copy.lastResort) {
        const asGood = rivals.filter(other => other.level !== null && other.level >= promise(copy));
        if (asGood.length && asGood.every(other => other.cents > copy.cents)) return false;
    }
    const hopeful = mayBeClean(copy);
    let shown = 0, fair = 0, better = 0, usual = 0, cheaper = 0;
    /** The least a miss usually comes to: a copy that might have been clean often turns out played, not only lightly played. */
    const miss = Math.min(copy.best - 1, 1);
    /** What the copy will probably come to: what its title says, or a step less than the best it could be. */
    const likely = copy.claimed || copy.best < 2 ? copy.best : promise(copy) - (copy.hoped ? 0 : 1);
    for (const other of rivals) {
        if (other.level === null) continue;
        shown += other.weight;
        if (other.level > 0 && other.cents <= copy.cents * POOR_VALUE * premium(other.level, likely as Level, worth)) fair += other.weight;
        // A copy sold as clean is worth finding at any price until clean ones that cost less are known.
        const most = other.level >= copy.best ? hopeful && other.grade ? GRADE_PREMIUM ** Math.max(0, HOPED_GRADE - other.grade) : 1 : copy.claimed ? Infinity : premium(copy.best, other.level, worth);
        if (other.cents * most <= copy.cents) better += other.weight;
        if (other.level >= miss && other.level < copy.best) usual += other.weight;
        if (other.level >= miss && other.cents <= copy.cents) cheaper += other.weight;
    }
    // A long run of misses says this copy probably misses too. Where such misses can still be picks, it matters if it costs less than those found.
    // One that may well be clean is judged on its own.
    if (!copy.claimed && !hopeful && dry >= (copy.longShot || fair >= PICKS_WANTED ? DRY_STREAK : 2 * DRY_STREAK) && (copy.longShot || !usual || cheaper >= 1)) return true;
    if (copy.lastResort) return !fill || shown >= (copy.unlikely ? 1 : PICKS_WANTED);
    return (!fill || fair >= PICKS_WANTED) && better >= copy.rivals;
}

/** Whether this copy could be the best deal: its title or its full check says it is lightly played or better, and every graded copy as good costs more. */
export const couldLead = (copy: Prospect, graded: Iterable<Rival>) => !copy.lastResort && (copy.claimed || Boolean(copy.promising)) &&
    [...graded].every(other => other.level === null || other.level < copy.best || other.cents > copy.cents);

/** A graded copy's price for its condition, to name the best one while a search still runs. The finished search compares them more
 * carefully. In three live searches on December 25 this named the same copy among those compared. */
export const priceForGrade = (cents: number, grade: number, worth: Worth = {}) => cents / worthAt(gradeLevel(grade), worth) / GRADE_PREMIUM ** Math.max(0, grade - 7);

/** The copies most likely to matter come first: a fair price for the condition they probably have. */
export function byProspect(a: Prospect, b: Prospect, criteria: Pick<CardSearchRequest, "condition">, value: Worth = {}): number {
    const broad = !onlyOneCondition(criteria);
    const worth = (copy: Prospect) => copy.cents / (broad ? worthAt((copy.claimed ? copy.best : Math.max(0, promise(copy) - (copy.hoped ? 0 : 1))) as Level, value) : 1);
    return Number(a.lastResort) - Number(b.lastResort) || Number(Boolean(a.late)) - Number(Boolean(b.late)) || (broad ? 0 : Number(a.longShot) - Number(b.longShot)) || worth(a) - worth(b) || a.cents - b.cents;
}
