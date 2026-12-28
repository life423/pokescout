import type { CardSearchRequest, RawConditionFilter } from "../../shared/card-search.ts";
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

const priceOf = (value: CardValue, code: ConditionCode) => value.conditions.find(row => row.condition === code)?.price ?? null;

/** What a copy of the searched condition or grade sells for. Null when nothing says, which is never treated as worthless. */
export function askedWorth(value: CardValue | null, criteria: Required<CardSearchRequest>): number | null {
    if (!value) return null;
    if (value.target.kind === "graded") return value.estimate.price;
    const floor = askedFloor(criteria.condition);
    return floor ? priceOf(value, floor) : null;
}

/** The most this copy could be worth if a closer look raised its first grade one step, or settled an open one. */
export function bestWorth(value: CardValue | null, card: Pick<AuctionCard, "grade" | "worth">, criteria: Required<CardSearchRequest>, open: boolean): number | null {
    const code = CONDITION_CODES.find(entry => entry === card.grade);
    if (!value || !code || card.worth == null) return card.worth ?? null;
    // CONDITION_CODES runs from best to worst.
    const up = CONDITION_CODES[Math.max(0, CONDITION_CODES.indexOf(code) - 1)]!;
    return Math.max(card.worth, priceOf(value, up) ?? 0, open ? askedWorth(value, criteria) ?? 0 : 0);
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
        const room = auctionRoom({ ...row.card, worth: row.best }, now);
        const tier = room !== null && room <= 0 ? 3 : room !== null && room >= leading ? 0 : row.matches ? 1 : 2;
        return { row, tier, room: room ?? -Infinity };
    });
    return rows.sort((a, b) => a.tier - b.tier || (a.room === b.room ? 0 : b.room - a.room) || bySoonest(a.row.card, b.row.card))[0]?.row;
}
