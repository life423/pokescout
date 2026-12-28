import { CONDITION_NAMES, type ConditionCode } from "../../shared/photo-grade.ts";
import { emptyLists, listKey, MOVER_DIRECTIONS, MOVER_WINDOWS, type MoverLists, type MoverRow, type MoverWindow } from "../../shared/movers/types.ts";
import type { JustTcgCard, JustTcgMarket, JustTcgVariant } from "./scan.ts";

// Pure ranking. A card either makes a list or it doesn't: nothing here is
// shown as a warning.

export const MIN_PRICE = 20;
const MIN_PREVIOUS = 10;
/** Moves bigger than this (either way) need busier cards. */
const BIG_MOVE_PCT = 50;
const BIG_MOVE_SALES_7D = 5;
/** The same pace over 30 days, for a scan whose weekly counts are too low to use. */
const BIG_MOVE_SALES_30D = 21;
const MONTH_SALES = 12;
/** The starting price must sit within 2x of the 30-day average. */
const AVG_FACTOR = 2;
const MAX_RISE_PCT = 500;
/** Rows kept per list. The page shows 100; extra rows keep a higher price floor full. */
export const KEEP_PER_LIST = 300;

const num = (value: unknown): number | null => typeof value === "number" && Number.isFinite(value) ? value : null;
const norm = (value: unknown) => String(value ?? "").trim().toLowerCase();

export function isRawEnglish(variant: JustTcgVariant): boolean {
    return (variant.grading === null || variant.grading === undefined)
        && (variant.type === undefined || variant.type === null || norm(variant.type) === "raw")
        && (norm(variant.language) || "english") === "english"; // JustTCG: a price with no language is English.
}
const market = (variant: JustTcgVariant): JustTcgMarket | undefined => variant.markets?.[0] ?? undefined;
const salesIn = (m: JustTcgMarket, period: "7d" | "30d") => Math.max(0, num(m.periods?.[period]?.sales_count) ?? 0);

/** Change percent for a window, or null when JustTCG has none. */
export function changeFor(m: JustTcgMarket, window: MoverWindow): number | null {
    if (window === "24h") return num(m.change_24h_pct);
    return num(m.periods?.[window]?.change_pct);
}

function eligibleFor(window: MoverWindow, sales7d: number, sales30d: number, weekLow: boolean): boolean {
    if (weekLow) return sales30d >= MONTH_SALES;
    return window === "30d" ? sales7d >= 2 && sales30d >= MONTH_SALES : sales7d >= 3 && sales30d >= 5;
}

/** Too few cards to say anything about the whole market. */
const MIN_CARDS = 500;
/** Whether the scan's weekly sales counts are too low to use: all the cards together show under half the sales a week should
 * hold, going by their last 30 days. JustTCG's counts slid from Dec 21 to 25, 2026, until 254 of 490 busy cards showed no sale in a
 * week, and the lists emptied with them. Decided afresh by each scan, so the weekly rule returns as soon as the counts do. */
export function weekCountsLow(pool: Candidate[]): boolean {
    if (pool.length < MIN_CARDS) return false;
    const total = (key: "sales7d" | "sales30d") => pool.reduce((sum, { base }) => sum + base[key], 0);
    return total("sales7d") < total("sales30d") * 7 / 30 / 2;
}

/** Shadowless sets, and Base Set 1st Edition records (sold as Shadowless), carry bad prices. */
export function shadowlessRecord(setName: string, printing: string): boolean {
    return /shadowless/i.test(setName) || (/^base set/i.test(setName.trim()) && /1st edition/i.test(printing));
}

/** The 30-day average, low and high, when JustTCG sent all three. */
function range30(m: JustTcgMarket): { avg: number; min: number; max: number } | null {
    const period = m.periods?.["30d"];
    const avg = num(period?.avg), min = num(period?.min), max = num(period?.max);
    return avg !== null && min !== null && max !== null && avg > 0 && min <= max ? { avg, min, max } : null;
}
/** A starting price outside the 30-day range, or over 2x off its average, is a broken record. */
function startFits(previous: number, m: JustTcgMarket): boolean {
    const range = range30(m);
    if (!range) return false;
    const slack = 0.005; // prices are rounded to cents
    return previous >= range.min - slack && previous <= range.max + slack
        && previous <= range.avg * AVG_FACTOR && previous >= range.avg / AVG_FACTOR;
}

/** JustTCG names repeat the number ("Mega Gengar ex - 056/094"); the page shows it separately. */
export function displayName(card: JustTcgCard): string {
    const name = String(card.name ?? "").trim();
    const number = String(card.number ?? "").trim();
    return number ? name.replace(" - " + number, "").replace(/\s{2,}/g, " ").trim() || name : name;
}

const round2 =(value: number) => Math.round(value * 100) / 100;

export interface Candidate { base: Omit<MoverRow, "previousPrice" | "changePct" | "changeUsd">; market: JustTcgMarket }

/** One condition, raw, English rows at $20 and up that survive the card-level checks. */
export function candidates(cards: JustTcgCard[], condition: ConditionCode = "NM"): Candidate[] {
    const out: Candidate[] = [];
    const seen = new Set<string>();
    for (const card of cards) {
        const tcgplayerId = String(card.external_ids?.tcgplayer ?? "").trim();
        if (!/^[1-9]\d*$/.test(tcgplayerId)) continue;
        const setName = String(card.set?.name ?? "").trim();
        const variants = (card.variants ?? []).filter(isRawEnglish);
        for (const variant of variants) {
            if (norm(variant.condition) !== norm(CONDITION_NAMES[condition])) continue;
            const m = market(variant);
            const price = num(m?.price);
            if (!m || price === null || price < MIN_PRICE) continue;
            const printing = String(variant.printing ?? "").trim() || "Normal";
            if (shadowlessRecord(setName, printing)) continue;
            // Near Mint priced under Lightly Played (same printing) is a broken record.
            if (condition === "NM" || condition === "LP") {
                const other = variants.find(item => norm(item.condition) === (condition === "NM" ? "lightly played" : "near mint") && norm(item.printing) === norm(variant.printing));
                const otherPrice = other ? num(market(other)?.price) : null;
                if (otherPrice !== null && (condition === "NM" ? price < otherPrice : price > otherPrice)) continue;
            }
            const key = tcgplayerId + "|" + norm(printing);
            if (seen.has(key)) continue;
            seen.add(key);
            const moves: Partial<Record<MoverWindow, number>> = {};
            for (const window of MOVER_WINDOWS) {
                const pct = changeFor(m, window);
                if (pct !== null && pct > -100 && pct <= MAX_RISE_PCT) moves[window] = round2(pct);
            }
            const range = range30(m);
            out.push({ market: m, base: {
                tcgplayerId, name: displayName(card), set: setName, number: card.number ? String(card.number) : null,
                ...(condition === "NM" ? {} : { condition }), printing, price: round2(price), sales7d: salesIn(m, "7d"), sales30d: salesIn(m, "30d"), moves,
                ...range ? { range30: { low: round2(range.min), high: round2(range.max), avg: round2(range.avg) } } : {},
            } });
        }
    }
    return out;
}

/** One row for a window, or null when it can't make that window's lists. */
export function moverFor(candidate: Candidate, window: MoverWindow, weekLow = false): MoverRow | null {
    const { base, market: m } = candidate;
    if (!eligibleFor(window, base.sales7d, base.sales30d, weekLow)) return null;
    const pct = changeFor(m, window);
    if (pct === null || pct === 0 || pct <= -100 || pct > MAX_RISE_PCT) return null;
    if (Math.abs(pct) > BIG_MOVE_PCT && (weekLow ? base.sales30d < BIG_MOVE_SALES_30D : base.sales7d < BIG_MOVE_SALES_7D)) return null;
    const previous = base.price / (1 + pct / 100);
    // Both ends must clear the price floor; MIN_PREVIOUS is a backstop if the floor ever drops.
    if (!Number.isFinite(previous) || previous < MIN_PREVIOUS || previous < MIN_PRICE) return null;
    if (!startFits(previous, m)) return null;
    return { ...base, previousPrice: round2(previous), changePct: round2(pct), changeUsd: round2(base.price - previous), ...(weekLow && { weekLow }) };
}

export function rankMovers(cards: JustTcgCard[], keep = KEEP_PER_LIST, pool = candidates(cards)): MoverLists {
    const lists = emptyLists(), weekLow = weekCountsLow(pool);
    for (const window of MOVER_WINDOWS) {
        const rows = pool.map(candidate => moverFor(candidate, window, weekLow)).filter((row): row is MoverRow => row !== null);
        for (const direction of MOVER_DIRECTIONS) {
            const up = direction === "up";
            lists[listKey(window, direction)] = rows
                .filter(row => up ? row.changePct > 0 : row.changePct < 0)
                // Biggest move first; ties go to the bigger dollar move, then the busier card.
                .sort((a, b) => (up ? b.changePct - a.changePct : a.changePct - b.changePct)
                    || Math.abs(b.changeUsd) - Math.abs(a.changeUsd) || b.sales30d - a.sales30d || a.tcgplayerId.localeCompare(b.tcgplayerId))
                .slice(0, keep);
        }
    }
    return lists;
}
/** Keep the existing NM history and mixed estimate independent of the other raw markets. */
export function conditionLists(cards: JustTcgCard[]) {
    const rank = (code: ConditionCode) => rankMovers(cards, undefined, candidates(cards, code));
    return { LP: rank("LP"), MP: rank("MP"), HP: rank("HP"), DMG: rank("DMG") };
}
