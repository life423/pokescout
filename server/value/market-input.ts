import type { CheckedSale } from "../../shared/market-value.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import type { TitleRead } from "./condition.ts";
import { estimateValue, saleWeight } from "./estimate.ts";
import type { SaleHistory } from "./market-models.ts";

/** One exact raw printing, after checkSales. Forecasts know only closed UTC days.
 * Copy before using the production estimator, which annotates every sale. */
export function prepareSales(checked: readonly CheckedSale[], condition: ConditionCode, asOf: string,
    reads?: ReadonlyMap<number, TitleRead>): SaleHistory {
    const today = new Date(asOf).toISOString().slice(0, 10);
    const unique = new Map<string, CheckedSale | null>();
    for (const s of checked) {
        if (!s.counted || !s.graph || s.grader || s.grade || s.currency !== "USD" || s.attribution !== "exact" ||
            !Number.isFinite(s.price) || s.price <= 0 || !(Date.parse(s.soldOn) < Date.parse(today))) continue;
        const key = s.itemId || "sale-" + s.id;
        const old = unique.get(key);
        if (old === undefined) unique.set(key, { ...s });
        else if (old && (old.price !== s.price || old.soldOn !== s.soldOn || old.condition !== s.condition ||
            old.saleType !== s.saleType || old.sellerCountry !== s.sellerCountry ||
            saleWeight(old, today, reads) !== saleWeight(s, today, reads))) unique.set(key, null);
    }
    const rows = [...unique.values()].filter((s): s is CheckedSale => s !== null)
        .sort((a,b) => Date.parse(a.soldOn) - Date.parse(b.soldOn) || a.price - b.price || a.id - b.id);
    const current = estimateValue(rows, {kind:"raw", condition}, today, reads).price;
    const end = Date.parse(today);
    return { condition, asOf, current, samples: rows.filter(s => s.counted).map(s => ({
        age: Math.round((end - Date.parse(s.soldOn)) / 86400000), price: s.price, weight: s.weight,
        // Kalman time evolution already accounts for age.
        reliability: saleWeight(s, s.soldOn, reads)
    })) };
}
