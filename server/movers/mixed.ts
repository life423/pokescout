import { MOVER_WINDOWS, type MoversSnapshot, type MoverWindow } from "../../shared/movers/types.ts";
import { createMarketArchive } from "./archive.ts";
import { conditionLists, changeFor, displayName, isRawEnglish, MIN_PRICE, rankMovers, shadowlessRecord, type Candidate } from "./rank.ts";
import type { JustTcgCard, JustTcgMarket } from "./scan.ts";

const normalize = (s?: string | null) => s?.trim().toLowerCase() || "";
const conditions = new Set(["near mint", "lightly played", "moderately played", "heavily played", "damaged"]);

// Hold the last 30 days' sales weights fixed at both ends. A change in the
// fraction of worn copies sold must not by itself look like a price change.
export function mixedLists(cards: JustTcgCard[]) {
    const pool: Candidate[] = [];
    const seen = new Set<string>();
    for (const card of cards) {
        const tcgplayerId = String(card.external_ids?.tcgplayer ?? "").trim();
        const set = card.set?.name?.trim() ?? "";
        if (!/^[1-9]\d*$/.test(tcgplayerId)) continue;
        const groups = new Map<string, Map<string, JustTcgMarket>>();
        for (const v of card.variants ?? []) {
            const condition = normalize(v.condition), printing = v.printing?.trim() || "Normal";
            const m = v.markets?.[0];
            if (!isRawEnglish(v) || !conditions.has(condition) || !m || shadowlessRecord(set, printing)) continue;
            const group = groups.get(printing) ?? new Map<string, JustTcgMarket>();
            group.set(condition, m);
            groups.set(printing, group);
        }
        for (const [printing, group] of groups) {
            const key = tcgplayerId + "|" + normalize(printing);
            if (seen.has(key) || (group.get("near mint")?.price ?? Infinity) < (group.get("lightly played")?.price ?? 0)) continue;
            const weight = (m: JustTcgMarket) => m.periods?.["30d"]?.sales_count ?? 0;
            const active = [...group.values()].filter(m => weight(m) > 0);
            const sales30d = active.reduce((n, m) => n + weight(m), 0);
            if (!sales30d || active.some(m => !(Number(m.price) > 0))) continue;
            const mean = (read: (m: JustTcgMarket) => number) => active.reduce((n, m) => n + read(m) * weight(m), 0) / sales30d;
            const price = mean(m => Number(m.price));
            if (price < MIN_PRICE || !Number.isFinite(price)) continue;
            const moves: Partial<Record<MoverWindow, number>> = {};
            for (const window of MOVER_WINDOWS) {
                const before = mean(m => {
                    const pct = changeFor(m, window);
                    return pct !== null && pct > -100 && pct <= 500 ? Number(m.price) / (1 + pct / 100) : NaN;
                });
                if (Number.isFinite(before)) moves[window] = Math.round((price / before - 1) * 10000) / 100;
            }
            const stat = (field: "min" | "max" | "avg") => mean(m => m.periods?.["30d"]?.[field] ?? NaN);
            const sales7d = active.reduce((n, m) => n + (m.periods?.["7d"]?.sales_count ?? 0), 0);
            seen.add(key);
            pool.push({ base: { tcgplayerId, printing, name: displayName(card), set, number: card.number || null,
                allConditions: true, price: Math.round(price * 100) / 100, sales7d, sales30d, moves },
                market: { price, change_24h_pct: moves["24h"], periods: { "7d": { change_pct: moves["7d"] },
                    "30d": { change_pct: moves["30d"], min: stat("min"), max: stat("max"), avg: stat("avg") } } } });
        }
    }
    return rankMovers(cards, undefined, pool);
}

// Before the first new scan, recover matched daily prices for known printings.
// Older snapshots lack both longer-window deltas and names outside the saved lists.
export async function archivedLists(snapshot: MoversSnapshot, archive = createMarketArchive()) {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(new Date(snapshot.generatedAt));
    const prior = new Date(Date.parse(day) - 86400000).toISOString().slice(0, 10);
    const [now, then] = await Promise.all([archive.load(day), archive.load(prior)]);
    if (!now || !then || now.day !== day || then.day !== prior) return undefined;
    const previous = new Map(then.rows.map(([id, print, condition, price]) => [JSON.stringify([id, print, condition]), price]));
    const cards = new Map<string, JustTcgCard>();
    for (const row of Object.values(snapshot.lists).flat()) {
        cards.set(row.tcgplayerId + "|" + row.printing, { name: row.name, number: row.number, set: { name: row.set },
            external_ids: { tcgplayer: row.tcgplayerId }, variants: [] });
    }
    for (const [id, printing, condition, price, week, , month, avg, min, max] of now.rows) {
        const old = previous.get(JSON.stringify([id, printing, condition]));
        cards.get(id + "|" + printing)?.variants?.push({ printing, condition, markets: [{ price,
            change_24h_pct: old && price ? (price / old - 1) * 100 : null,
            periods: { "7d": { sales_count: week }, "30d": { sales_count: month, avg, min, max } } }] });
    }
    const known = [...cards.values()];
    return { all: mixedLists(known), ...conditionLists(known) };
}
