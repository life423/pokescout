import sql from "mssql";
import type { CardPrinting, EstimateDay, SoldSale } from "../../shared/market-value.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import { dbSettings } from "../db/config.ts";
import { digest, type Observation } from "../db/observations.ts";
import { getPool } from "../db/pool.ts";
import { checkSales } from "./clean.ts";
import type { TitleRead } from "./condition.ts";
import type { SaleRecord } from "./sale-records.ts";
import { estimateValue } from "./estimate.ts";

// A point is a contemporaneous observation, never a replay of today's full cache
// at a past cutoff. Bump the series version when changing its pricing model.
const version = 1;
const kind = "value-condition-day";
const dayMs = 86_400_000;
function key(card: CardPrinting, band: ConditionCode, date: string) {
    return digest(JSON.stringify([kind, version, card.catalogId, card.set, card.number, card.variant,
        card.finish, card.edition, band, date]));
}
type Basis = { salesUsed: number; lastSale: string };
export function dayObservation(card: CardPrinting, band: ConditionCode, date: string, price: number, basis?: Basis): Observation {
    return { table: "value_snapshots", key: key(card, band, date), data: { kind, version, date, price,
        ...(basis && { salesUsed: basis.salesUsed, lastSale: basis.lastSale }) } };
}

export function closedDayEstimate(sales: readonly SoldSale[], card: CardPrinting, condition: ConditionCode,
    date: string, reads: ReadonlyMap<number, TitleRead>, records?: ReadonlyMap<number, SaleRecord>) {
    // Exclude today before identity resolution and relist deduplication. A newer
    // copy of an item must not suppress a sale already known at this cutoff.
    const target = { kind: "raw", condition } as const;
    const eligible = sales.filter(s => Date.parse(s.soldOn) < Date.parse(date) &&
        new Date(s.soldOn).toISOString().slice(0, 10) === s.soldOn);
    const checked = checkSales(eligible, card, target, reads, records);
    const { price, salesUsed } = estimateValue(checked, target, date, reads);
    const lastSale = checked.find(s => s.counted)?.soldOn; // checkSales sorts newest first
    if (!lastSale || !price || !Number.isFinite(price) || price <= 0) return null;
    return { price, salesUsed, lastSale };
}

export function closedDayPrice(...args: Parameters<typeof closedDayEstimate>) {
    return closedDayEstimate(...args)?.price ?? null;
}

type Saved = Pick<Observation, "key" | "data">;
export type DayReader = (keys: string[], signal: AbortSignal) => Promise<Saved[]>;

// One bounded, parameterized lookup by primary keys. No seller or offer data,
// no database startup, migrations or retries on behalf of the graph.
export const readDays: DayReader = async (keys, signal) => {
    const settings = dbSettings();
    if (!settings) return [];
    const request = (await getPool(settings)).request();
    if (signal.aborted) return [];
    const cancel = () => { try { request.cancel(); } catch { /* read already finished */ } };
    signal.addEventListener("abort", cancel, { once: true });
    try {
        const rows = await request.input("keys", sql.NVarChar(sql.MAX), JSON.stringify(keys))
            .query(`SELECT row_key, payload FROM dbo.value_snapshots
                WHERE row_key IN (SELECT CONVERT(char(64), value) FROM OPENJSON(@keys))`);
        return rows.recordset.flatMap(r => {
            try { return [{ key: r.row_key, data: JSON.parse(r.payload) }]; } catch { return []; }
        });
    } finally { signal.removeEventListener("abort", cancel); }
};

export async function daySeries(card: CardPrinting, band: ConditionCode, today: string, current: number | null,
    read?: DayReader): Promise<EstimateDay[]> {
    const points = new Map<string, EstimateDay>();
    if (read) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const dates = new Map<string, string>();
            for (let back = 0; back <= 365; back++) {
                const day = new Date(Date.parse(today) - back * dayMs).toISOString().slice(0, 10);
                dates.set(key(card, band, day), day);
            }
            const controller = new AbortController();
            const timeout = new Promise<Saved[]>(resolve => {
                timer = setTimeout(() => { resolve([]); controller.abort(); }, 50);
            });
            for (const row of await Promise.race([read([...dates.keys()], controller.signal), timeout])) {
                const date = dates.get(row.key), d = row.data;
                if (date && d?.date === date && d.kind === kind && d.version === version &&
                    typeof d.price === "number" && Number.isFinite(d.price) && d.price > 0) {
                    const basis = typeof d.salesUsed === "number" && Number.isSafeInteger(d.salesUsed) && d.salesUsed > 0 &&
                        typeof d.lastSale === "string" && /^\d{4}-\d\d-\d\d$/.test(d.lastSale) && Date.parse(d.lastSale) < Date.parse(date)
                        ? { salesUsed: d.salesUsed, lastSale: d.lastSale } : undefined;
                    if (!basis && ("salesUsed" in d || "lastSale" in d)) continue;
                    points.set(date, { date, price: d.price, evidence: "sales", ...basis });
                }
            }
        } catch { /* Optional history. Today's independent result stays available. */ }
        finally { clearTimeout(timer); }
    }
    if (current !== null && Number.isFinite(current) && current > 0)
        points.set(today, { date: today, price: current, evidence: "sales" });
    return [...points.values()].sort((a,b) => a.date.localeCompare(b.date));
}
