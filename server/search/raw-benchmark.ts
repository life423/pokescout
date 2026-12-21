import type { ConditionPrice } from "../../shared/market-value.ts";
import { conditionCurve, rankRaw, saleBands, saleDay, uniqueSales, type RawOffer, type RawSale } from "./raw-rank.ts";

/** Value already deduplicates transactions. Keep this defensive against
 * overlapping pages. Sales have day precision, so withhold the whole day. */
export function backtestSales(sales: readonly RawSale[]) {
    return uniqueSales(sales).flatMap(sale => {
        if (!sale.band) return [];
        const day = saleDay(sale.day);
        const history = sales.filter(s => s.id !== sale.id && saleDay(s.day) < day);
        const estimate = saleBands(history, sale.day).find(b => b.band === sale.band);
        return estimate ? [{ estimate: estimate.median, actual: sale.price, band: sale.band }] : [];
    });
}

/** Runs offline over one frozen exact printing. Only compare order, never
 * treat agreement with the old selector as evidence of buyer accuracy. */
export function benchmarkRaw(offers: readonly RawOffer[], sales: readonly RawSale[], day: string, incumbent: readonly string[], prices: readonly ConditionPrice[] = []) {
    const bands = saleBands(sales, day);
    const rank = (rows: readonly RawOffer[]) => rankRaw(rows, bands, 5, conditionCurve(prices, day));
    const picks = rank(offers);
    const ids = picks.map(p => p.id);
    const same = (other: readonly string[]) => ids.length === other.length && ids.every((id, i) => other[i] === id);
    const reversed = [...offers].reverse();
    const interleaved = offers.filter((_, i) => i % 2).concat(offers.filter((_, i) => !(i % 2)));
    const available = new Set(offers.map(o => o.id));
    const absentIncumbents = incumbent.filter(id => !available.has(id));
    const first = picks[0];
    // Neither check proves independent selection or a live offer. Keep
    // under-supported comparisons visible instead of scoring them as wins.
    const ceilingCheck = first?.buyCeiling == null ? "unsupported" :
        first.total > first.buyCeiling ? "above" : "within";
    return { picks, absentIncumbents, ceilingCheck, stable: [reversed, interleaved].every(rows => same(rank(rows).map(p => p.id))),
        sameTop: !!ids.length && ids[0] === incumbent[0], sameFive: ids.length === 5 && same(incumbent),
        overlap: ids.filter(id => incumbent.includes(id)).length, backtest: backtestSales(sales) };
}
