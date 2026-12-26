import type { DailyPrice } from "../../api";
import { median } from "../../../../shared/median.ts";

// How far a card's TCGplayer price has moved, from the daily prices its chart already loaded. Both ends are recorded prices.
// A stretch the history doesn't reach is left out rather than guessed at.

const DAY_MS = 86_400_000;
export const CHANGE_DAYS = [7, 30, 90, 365] as const;
/** A day without a price takes the last one before it, up to this old. */
const CARRY_DAYS = 3;
/** From this many days on, a hole in the records may also be bridged by the first price after it, up to CARRY_DAYS later. On a
 *  shorter stretch that would be a different stretch. */
const LATE_START_DAYS = 90;
/** A price this many times off the days around it was a stray listing, not what the card cost. */
const STRAY = 2;

export interface PriceChange { days: number; /** The day the starting price was recorded. */ since: string; from: number; to: number; percent: number }

export function priceChanges(history: readonly DailyPrice[], price: number, today: string): PriceChange[] {
    const now = Date.parse(today), known = history.filter(day => day.price > 0 && day.date < today).sort((a, b) => a.date.localeCompare(b.date));
    return CHANGE_DAYS.flatMap(days => {
        const start = now - days * DAY_MS, within = (from: number, to: number) => known.filter(day => Date.parse(day.date) >= start + from * DAY_MS && Date.parse(day.date) <= start + to * DAY_MS);
        const first = within(-CARRY_DAYS, 0).at(-1) ?? (days >= LATE_START_DAYS ? within(0, CARRY_DAYS)[0] : undefined);
        if (!first) return [];
        const usual = median(within(-CARRY_DAYS, CARRY_DAYS).map(day => day.price))!;
        if (first.price > usual * STRAY || first.price * STRAY < usual) return [];
        return [{ days, since: first.date, from: first.price, to: price, percent: (price / first.price - 1) * 100 }];
    });
}
