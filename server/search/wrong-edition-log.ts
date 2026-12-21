import path from "node:path";
import { DATA_DIR } from "../lib/paths.ts";
import { writeJsonAtomic } from "../lib/atomic-json.ts";
import { readDataFile } from "../storage/data-file.ts";
import { sqlDocument, withDocumentLock } from "../storage/documents.ts";
import type { PhotoEdition } from "../../shared/catalog-photo.ts";

// Every time a catalog stock photo turns out to show another edition than the printing it was
// fetched for (or its edition can't be read), it is logged here: one row per photo and wanted
// edition, counted each time it happens. This is the work list for our own photo table, which
// will replace the catalog's photo for these printings. Hosted, it lives in Azure SQL like the
// other data documents; locally it is a JSON file in the data folder.

export interface WrongEditionRow {
    url: string;
    name: string;
    set: string;
    number: string;
    catalogId?: string;
    tcgplayerId?: string;
    /** The printing the photo was wanted for. */
    wanted: PhotoEdition;
    /** What the photo shows: another edition, or "unknown" when its printed marks can't be read. */
    shows: PhotoEdition | "unknown";
    /** Where it was seen. */
    where: "find" | "check-value" | "movers";
    count: number;
    firstSeen: string;
    lastSeen: string;
}
export interface WrongEditionLog { version: 1; rows: Record<string, WrongEditionRow> }
export type WrongEdition = Omit<WrongEditionRow, "count" | "firstSeen" | "lastSeen">;
export type LogWrongEdition = (entry: WrongEdition) => Promise<void>;

/** The most rows kept; the least recently seen go first. */
export const MAX_ROWS = 5000;

const rowKey = (entry: WrongEdition) => `${entry.url}|${entry.wanted}`;

export function addWrongEdition(log: WrongEditionLog, entry: WrongEdition, now: Date): WrongEditionLog {
    const key = rowKey(entry), at = now.toISOString(), seen = log.rows[key];
    const rows = { ...log.rows, [key]: { ...entry, count: (seen?.count ?? 0) + 1, firstSeen: seen?.firstSeen ?? at, lastSeen: at } };
    const keys = Object.keys(rows);
    if (keys.length > MAX_ROWS) for (const old of keys.sort((a, b) => rows[a]!.lastSeen.localeCompare(rows[b]!.lastSeen)).slice(0, keys.length - MAX_ROWS)) delete rows[old];
    return { version: 1, rows };
}

export function createWrongEditionLog(file = path.join(DATA_DIR, "catalog-photos", "wrong-edition.json"), now = () => new Date()) {
    const load = async (): Promise<WrongEditionLog> => {
        try {
            const saved = JSON.parse(await readDataFile(file, "utf8")) as WrongEditionLog;
            return saved?.version === 1 && saved.rows && typeof saved.rows === "object" ? saved : { version: 1, rows: {} };
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return { version: 1, rows: {} };
            throw error;
        }
    };
    // One write at a time in this process; the SQL lock covers other replicas.
    let queue: Promise<void> = Promise.resolve();
    const record: LogWrongEdition = entry => {
        const write = async () => { await writeJsonAtomic(file, addWrongEdition(await load(), entry, now())); };
        queue = queue.then(() => sqlDocument(file) ? withDocumentLock(file, write) : write()).catch(error =>
            console.warn(`Wrong-edition photo log could not be saved: ${error instanceof Error ? error.message : String(error)}`));
        return queue;
    };
    return { load, record };
}

const live = createWrongEditionLog();
/** Logs a wrong-edition photo. Never throws: a log failure must not break a page. */
export const logWrongEdition: LogWrongEdition = entry => {
    console.info(`Catalog photo shows ${entry.shows}, wanted ${entry.wanted}: ${entry.name} ${entry.set} ${entry.number} (${entry.where}) ${entry.url}`);
    return live.record(entry);
};
