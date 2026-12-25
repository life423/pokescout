import path from "node:path";
import { promisify } from "node:util";
import { gunzip, gzip } from "node:zlib";
import { writeFileAtomic } from "../lib/atomic-json.ts";
import { DATA_DIR } from "../lib/paths.ts";
import { readDataFile } from "../storage/data-file.ts";
import { isRawEnglish } from "./rank.ts";
import type { JustTcgCard, JustTcgPeriod } from "./scan.ts";

// Every daily scan in full, one small compressed file a day, kept for good. JustTCG can give a year of past
// prices again, but not how many copies had sold by a given day. No page reads these; they are for testing
// price formulas later. Unlike the lists, nothing is filtered out as a suspect price: a test can do that itself.

/** One printing in one condition. Prices are dollars; a null was missing from the reply, and a missing window's sales are 0. */
export const ARCHIVE_COLUMNS = ["tcgplayerId", "printing", "condition", "price", "sales7d", "average7d", "sales30d", "average30d", "low30d", "high30d"] as const;
export type ArchiveRow = [string, string, string, number | null, number | null, number | null, number | null, number | null, number | null, number | null];
export interface ArchiveDay { version: 1; day: string; columns: typeof ARCHIVE_COLUMNS; rows: ArchiveRow[] }
export interface MarketArchive { save(day: string, cards: JustTcgCard[]): Promise<{ rows: number; bytes: number }>; load(day: string): Promise<ArchiveDay | null> }

const pack = promisify(gzip), unpack = promisify(gunzip);
export const packDay = (day: ArchiveDay): Promise<Buffer> => pack(JSON.stringify(day));
export const unpackDay = async (packed: Buffer) => JSON.parse((await unpack(packed)).toString("utf8")) as ArchiveDay;
const num = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;

export function archiveRows(cards: JustTcgCard[]): ArchiveRow[] {
    return cards.flatMap(card => {
        const id = String(card.external_ids?.tcgplayer ?? "").trim();
        if (!/^[1-9]\d*$/.test(id)) return [];
        return (card.variants ?? []).filter(isRawEnglish).flatMap((variant): ArchiveRow[] => {
            const market = variant.markets?.[0];
            if (!market || !variant.condition) return [];
            const week = market.periods?.["7d"], month = market.periods?.["30d"];
            // JustTCG leaves out a window with no sales; with no windows at all, the count is unknown.
            const sales = (period?: JustTcgPeriod | null) => period ? num(period.sales_count) : market.periods ? 0 : null;
            return [[id, String(variant.printing ?? "").trim() || "Normal", variant.condition, num(market.price),
                sales(week), num(week?.avg), sales(month), num(month?.avg), num(month?.min), num(month?.max)]];
        });
    });
}

export function createMarketArchive(directory = path.join(DATA_DIR, "movers", "days")): MarketArchive {
    const fileOf = (day: string) => {
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("An archive day must be YYYY-MM-DD.");
        return path.join(directory, `${day}.json.gz`);
    };
    return {
        async save(day, cards) {
            const body: ArchiveDay = { version: 1, day, columns: ARCHIVE_COLUMNS, rows: archiveRows(cards) };
            const packed = await packDay(body);
            await writeFileAtomic(fileOf(day), packed);
            return { rows: body.rows.length, bytes: packed.length };
        },
        async load(day) {
            try { return await unpackDay(await readDataFile(fileOf(day))); }
            catch (error) {
                if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
                throw error;
            }
        },
    };
}
