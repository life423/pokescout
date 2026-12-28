import { matchesRawCondition, type CardSearchRequest, type RawConditionFilter } from "../../shared/card-search.ts";
import type { CardValue } from "../../shared/market-value.ts";
import { CONDITION_CODES, valueConditionForFilter, type ConditionCode } from "../../shared/photo-grade.ts";
import { auctionRoom, bySoonest } from "../../shared/auctions/room.ts";
import type { AuctionCard } from "../../shared/auctions/types.ts";

// Where an auction search spends its photo checks: on the copies that could change what the person sees.

/** The worst condition the search accepts, or null when it names no single floor. Mint is left out: one below it is still near mint. */
export function askedFloor(filter: RawConditionFilter = "any"): ConditionCode | null {
    return filter === "mint" ? null : valueConditionForFilter(filter);
}

const ONE_LOWER: Partial<Record<ConditionCode, { code: ConditionCode; filter: RawConditionFilter }>> = {
    NM: { code: "LP", filter: "lightly-played" },
    LP: { code: "MP", filter: "moderately-played" },
    MP: { code: "HP", filter: "heavily-played" },
};
/** The condition just under the searched one, for the separate "one condition lower" list. Never damaged. */
export const oneLower = (filter: RawConditionFilter = "any") => {
    const floor = askedFloor(filter);
    return floor ? ONE_LOWER[floor] ?? null : null;
};

/** One grade standing for each sold-price condition, to ask a search's filter about it. */
const TYPICAL = { NM: ["near-mint", 8], LP: ["lightly-played", 6], MP: ["moderately-played", 4], HP: ["heavily-played", 2], DMG: ["damaged", 1] } as const;
const accepts = (filter: RawConditionFilter | undefined, code: ConditionCode) =>
    matchesRawCondition(filter === "mint" ? "near-mint" : filter, { condition: TYPICAL[code][0], grade: TYPICAL[code][1] });

/** A price is only used to push copies back when enough real sales stand behind it (the price ceiling's rule). */
const MIN_SALES = 5;
const supported = (row: { price: number | null; estimated?: boolean; salesUsed: number }) =>
    row.estimated || row.salesUsed < MIN_SALES ? 0 : row.price ?? 0;

/**
 * The most that a copy the search accepts sells for. Null when nothing solid says: no searched condition, thin sales, or any
 * edition or finish, where a copy can be a printing worth far more than the priced one. Null is never treated as worthless.
 */
export function askedWorth(value: CardValue | null, criteria: Required<CardSearchRequest>): number | null {
    if (!value || criteria.edition === "any" || criteria.finish === "any") return null;
    if (value.target.kind === "graded") return supported(value.estimate) || null;
    const floor = askedFloor(criteria.condition);
    if (!floor) return null;
    // Without solid sales of the floor itself, a dearer condition's price would be all that is left to judge by.
    const rows = value.conditions.filter(row => row.condition !== "any" && accepts(criteria.condition, row.condition));
    return rows.some(row => row.condition === floor && supported(row)) ? Math.max(...rows.map(supported)) : null;
}

/** The most this copy could be worth if a closer look raised its first grade one step, or settled an open one. */
export function bestWorth(value: CardValue | null, card: Pick<AuctionCard, "grade" | "worth">, criteria: Required<CardSearchRequest>, open: boolean): number | null {
    const code = CONDITION_CODES.find(entry => entry === card.grade);
    if (!value || !code || card.worth == null) return card.worth ?? null;
    // CONDITION_CODES runs from best to worst. A better grade the search wouldn't accept is no upgrade.
    const up = CONDITION_CODES[Math.max(0, CONDITION_CODES.indexOf(code) - 1)]!;
    const raised = accepts(criteria.condition, up) ? value.conditions.find(row => row.condition === up)?.price ?? 0 : 0;
    return Math.max(card.worth, raised, open ? askedWorth(value, criteria) ?? 0 : 0);
}

export interface Gradable {
    card: AuctionCard;
    /** The most it could be worth after the closer look (bestWorth). */
    best: number | null;
    /** It already matches the search, on its first look. */
    matches: boolean;
}

/**
 * Which copy gets the next stronger grade: (0) one that could lead the list, the current leader included, (1) one that
 * already matches, (2) one just below the line that could pass, (3) last, one that costs too much even with a better grade.
 * `leading` is the most room any matching copy shows now.
 */
export function gradeNext<T extends Gradable>(waiting: readonly T[], leading: number, now: number): T | undefined {
    const rows = waiting.map(row => {
        // The likely end price is moved with the worth, so both describe the same condition.
        const { worth, predicted } = row.card;
        const room = auctionRoom({ ...row.card, worth: row.best, predicted: predicted && worth && row.best ? predicted * row.best / worth : predicted }, now);
        const tier = room !== null && room <= 0 ? 3 : room !== null && room >= leading ? 0 : row.matches ? 1 : 2;
        return { row, tier, room: room ?? -Infinity };
    });
    return rows.sort((a, b) => a.tier - b.tier || (a.room === b.room ? 0 : b.room - a.room) || bySoonest(a.row.card, b.row.card))[0]?.row;
}
