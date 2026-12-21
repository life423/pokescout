import type { ConditionPrice } from "../../shared/market-value.ts";
import { conditionCurve, rankRaw, saleBands, type RawOffer, type RawSale } from "./raw-rank.ts";

/** Value already deduplicates transactions. Keep this defensive against
 * overlapping pages. Sales have day precision, so withhold the whole day. */
export function backtestSales(sales: readonly RawSale[]) {
    const seen = new Set<string>();
    return sales.flatMap(sale => {
        if (!sale.id || seen.has(sale.id) || !sale.band || !Number.isFinite(sale.price) ||
            sale.price <= 0 || !Number.isFinite(Date.parse(sale.day))) return [];
        seen.add(sale.id);
        const history = sales.filter(s => s.id !== sale.id && s.day < sale.day);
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
    return { picks, stable: [reversed, interleaved].every(rows => same(rank(rows).map(p => p.id))),
        sameTop: !!ids.length && ids[0] === incumbent[0], sameFive: ids.length === 5 && same(incumbent),
        overlap: ids.filter(id => incumbent.includes(id)).length, backtest: backtestSales(sales) };
}
