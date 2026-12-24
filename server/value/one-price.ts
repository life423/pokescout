import type { ConditionCode } from "../../shared/photo-grade.ts";
import { CONDITION_ORDER, targetLabel, wrongPrices, type ConditionEstimate, type ConditionPrice } from "../../shared/market-value.ts";
import type { QuoteRow } from "./sold.ts";

/** Two prices this close are the same price read at different times, so the newer one is right. */
const CLOSE = 1.25;
/** This many eBay sales of a condition can say which of two far-apart prices is wrong. */
const SALES_TO_CHOOSE = 3;
const apart = (a: number, b: number) => Math.max(a, b) / Math.min(a, b);

/** JustTCG's current price for each raw condition of the printing. */
export function currentPrices(quotes: readonly QuoteRow[], asOf: string): ConditionPrice[] {
    return CONDITION_ORDER.flatMap(condition => {
        const label = targetLabel({ kind: "raw", condition }), row = quotes.find(quote => quote.condition === label);
        return row?.price && row.status === "current" ? [{ condition, price: Math.round(row.price * 100) / 100, asOf }] : [];
    });
}

/** One TCGplayer price per condition from the two services that report it, so Check value and Movers show the same number.
 * PKMNPrices updates once a day and JustTCG through the day, so JustTCG's is used while the two are close. Further apart, one
 * of them is wrong: the condition's own eBay sales decide, and with too few of those PKMNPrices stands unless only it looks wrong. */
export function onePrice(daily: readonly ConditionPrice[], current: readonly ConditionPrice[],
    sold: readonly Pick<ConditionEstimate, "condition" | "price" | "salesUsed">[]): ConditionPrice[] {
    const wrongDaily = wrongPrices(daily, sold), wrongCurrent = wrongPrices(current, sold);
    const pick = (condition: ConditionCode) => {
        const older = daily.find(row => row.condition === condition), newer = current.find(row => row.condition === condition);
        if (!older || !newer) return older ?? newer;
        if (apart(older.price, newer.price) <= CLOSE) return newer;
        const sales = sold.find(row => row.condition === condition);
        if (sales?.price && sales.salesUsed >= SALES_TO_CHOOSE) return apart(newer.price, sales.price) < apart(older.price, sales.price) ? newer : older;
        return wrongDaily.includes(condition) && !wrongCurrent.includes(condition) ? newer : older;
    };
    return CONDITION_ORDER.flatMap(condition => pick(condition) ?? []);
}
