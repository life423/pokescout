import "dotenv/config";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { localPool } from "../server/db/local-pool.ts";
import { isModernSet } from "../shared/sets.ts";
import { median } from "../shared/median.ts";

// Learns the usual step between conditions from JustTCG's weekly prices in the database on this computer. Calls nothing.
//   node --import tsx scripts/justtcg-gaps.ts <leave-out.json: an array of TCGplayer numbers> <out.json>
// One table for each month, learned only from weeks before it starts.

const CODES = ["NM", "LP", "MP", "HP", "DMG"] as const;
type Code = typeof CODES[number];
const NAMES: Record<string, Code> = { "Near Mint": "NM", "Lightly Played": "LP", "Moderately Played": "MP", "Heavily Played": "HP", Damaged: "DMG" };
const LEVEL: Record<Code, number> = { NM: 0.98, LP: 0.91, MP: 1.03, HP: 1.03, DMG: 1.03 };
const MONTHS = ["2026-07-01", "2026-08-01", "2026-09-01", "2026-10-01", "2026-11-01", "2026-12-01"];
const DAY = 86_400_000, FRESH = 60 * DAY;

/** A price by day, kept only for the days it changed. */
export type Series = [day: number, price: number][];
export type Printing = { set: string; conditions: Partial<Record<Code, Series>> };

function at(series: Series, day: number) {
    let found: Series[number] | undefined;
    for (const point of series) { if (point[0] > day) break; found = point; }
    return found;
}
/** A condition's middle gap to Near Mint, in logs of what copies sell for, over the Sundays before `before` when both had moved. */
export function cardGap(nearMint: Series, worn: Series, code: Code, before: number): number | null {
    const gaps: number[] = [], year = before - 365 * DAY, first = year + ((7 - new Date(year).getUTCDay()) % 7) * DAY;
    for (let day = first; day < before; day += 7 * DAY) {
        const a = at(worn, day), b = at(nearMint, day);
        // The first stored day is where the history starts, not a change.
        if (!a || !b || a[0] === worn[0]![0] || b[0] === nearMint[0]![0] || day - a[0] > FRESH || day - b[0] > FRESH) continue;
        gaps.push(Math.log(a[1] / LEVEL[code]) - Math.log(b[1] / LEVEL.NM));
    }
    return gaps.length ? median(gaps) : null;
}
const nearMintPrice = (series: Series) => median(series.map(point => point[1]));
const variance = (values: number[]) => { const mean = values.reduce((a, b) => a + b, 0) / values.length; return values.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, values.length - 1); };

export function learn(printings: readonly Printing[], months: readonly string[] = MONTHS) {
    const ratios = printings.flatMap(({ conditions: { NM, DMG } }) => NM && DMG && nearMintPrice(NM) >= 20 ? [nearMintPrice(DMG) / nearMintPrice(NM)] : []).sort((a, b) => a - b);
    const dear = ratios.length ? 1 / ratios[Math.floor(ratios.length * 0.05)]! : Infinity;
    const tables: Record<string, unknown> = {};
    for (const month of months) {
        const before = Date.parse(month);
        const cards = printings.flatMap(({ set, conditions }) => {
            const past = conditions.NM?.filter(point => point[0] < before);
            if (!past?.length || nearMintPrice(past) < dear) return [];
            const gaps: Partial<Record<Code, number>> = {};
            for (const code of CODES.slice(1)) {
                const gap = conditions[code] && cardGap(conditions.NM!, conditions[code]!, code, before);
                if (gap !== null && gap !== undefined) gaps[code] = gap;
            }
            return Object.keys(gaps).length ? [{ era: isModernSet(set) ? "modern" : "older", price: nearMintPrice(past), gaps }] : [];
        });
        const eras: Record<string, unknown> = {};
        for (const era of ["older", "modern"]) {
            const own = cards.filter(card => card.era === era), prices = own.map(card => card.price).sort((a, b) => a - b);
            const edges = [0.25, 0.5, 0.75].map(share => prices[Math.floor(prices.length * share)] ?? Infinity);
            const bands = [0, 1, 2, 3].map(band => own.filter(card => edges.filter(edge => card.price >= edge).length === band));
            const steps = bands.map(() => ({ NM: 1 }) as Record<string, number>);
            for (const code of CODES.slice(1)) {
                const all = own.flatMap(card => card.gaps[code] ?? []), groups = bands.map(cards => cards.flatMap(card => card.gaps[code] ?? []));
                if (!all.length) continue;
                const usual = median(all), middles = groups.map(group => group.length ? median(group) : usual);
                const within = groups.flatMap((group, i) => group.map(gap => (gap - middles[i]!) ** 2)).reduce((a, b) => a + b, 0) / all.length;
                const between = variance(middles), k = between > 0 ? within / between : Infinity;
                groups.forEach((group, i) => {
                    const share = group.length ? group.length / (group.length + k) : 0;
                    steps[i]![code] = Math.exp(usual + share * (middles[i]! - usual));
                });
            }
            for (const step of steps) { let most = 1; for (const code of CODES) if (step[code] !== undefined) most = step[code] = Math.round(Math.min(most, step[code]!) * 1000) / 1000; }
            eras[era] = { cards: own.length, edges: edges.map(edge => Math.round(edge * 100) / 100), bands: steps.map((step, i) => ({ cards: bands[i]!.length, step })) };
        }
        tables[month] = eras;
    }
    return { dearFrom: Math.round(dear * 100) / 100, printings: printings.length, tables };
}

async function main() {
    const [leaveOut, out] = process.argv.slice(2);
    if (!leaveOut || !out) throw Error("Give the list to leave out and where to write.");
    const skip = new Set((JSON.parse(await readFile(leaveOut, "utf8")) as (string | number)[]).map(String));
    const pool = localPool();
    await pool.connect();
    try {
        const printings = new Map<string, Printing>();
        const request = pool.request();
        request.stream = true;
        await new Promise<void>((resolve, reject) => {
            const series = new Map<number, Series>();
            request.on("row", row => {
                if (row.tcgplayer_id && skip.has(String(row.tcgplayer_id))) return;
                const code = NAMES[row.condition as string];
                if (!code || !row.tcgplayer_id) return;
                const key = row.tcgplayer_id + "|" + row.printing;
                const card: Printing = printings.get(key) ?? { set: row.set_name ?? "", conditions: {} };
                printings.set(key, card);
                let list = series.get(row.id);
                if (!list) { list = []; series.set(row.id, list); card.conditions[code] = list; }
                list.push([row.day.getTime(), Number(row.price)]);
            });
            request.on("error", reject);
            request.on("done", () => resolve());
            request.query(`SELECT p.id, p.tcgplayer_id, p.printing, p.condition, p.set_name, h.day, h.price FROM work.card_prices p
                JOIN work.card_price_history h ON h.price_id=p.id WHERE p.source='justtcg' AND p.condition IS NOT NULL AND p.condition<>'Sealed' ORDER BY p.id, h.day`);
        });
        const result = learn([...printings.values()]);
        await writeFile(out, JSON.stringify(result));
        console.log(JSON.stringify(result));
    } finally { await pool.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
    main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
