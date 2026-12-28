import path from "node:path";
import { randomUUID } from "node:crypto";
import { DATA_DIR } from "../lib/paths.ts";
import { writeJsonAtomic } from "../lib/atomic-json.ts";
import { readDataFile } from "../storage/data-file.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { pkmnPricesGet } from "../pricing/pkmnprices.ts";
import { priceResearchSummary } from "../pricing/research-budget.ts";
import { pkmnCatalogImage } from "../search/catalog/pkmnprices-catalog.ts";
import { labelCatalogPhoto, PHOTO_CHECK, type PhotoLabel } from "../search/catalog/catalog-photo-edition.ts";
import { logWrongEdition, type LogWrongEdition } from "../search/catalog/wrong-edition-log.ts";
import { printingPhoto, type PhotoEdition } from "../../shared/catalog-photo.ts";
import { rowEdition } from "../../shared/movers/photo.ts";
export { rowEdition };
import { isBackupImage, nameWords, tcgdexImageLookup, type BackupLookup } from "./tcgdex-images.ts";
import { deadPictureScan } from "../search/catalog/backup-scans.ts";
import { MOVER_DIRECTIONS, MOVER_WINDOWS, listKey, type MoverRow, type MoversSnapshot } from "../../shared/movers/types.ts";

// Card pictures for the Movers lists: PKMNPrices first, TCGdex as the backup
// (both asked at once for a new card), and a reviewed scan where one exists. JustTCG has no
// image field. Each card is looked up by its TCGplayer id at most once: a hit
// is kept for good, a miss is retried after a week. Only cards the page can
// show are looked up: the first 100 of each list at each price floor.
// One TCGplayer product covers both editions of a WOTC card (1st Edition and
// Unlimited are printings of it), but its one photo shows one of them. A photo
// of such a card is checked once for its edition and shown only on that row.

export const SHOWN_PER_LIST = 100;
export const PRICE_FLOORS = [20, 50, 100, 250, 500];
export const MISS_RETRY_MS = 7 * 24 * 60 * 60_000;
/** Raised when the backup lookup can find more than before, so its earlier misses are asked again. */
export const BACKUP_LOOKUP = 2;
/** Most PKMNPrices lookups in one run, once the cache holds most cards. */
export const LOOKUP_CAP = 150;
/** The cap while the cache is still mostly empty (the first fill). */
export const FIRST_FILL_CAP = 700;
/** Answers between progress saves during a fill. */
export const SAVE_EVERY = 25;
/** Consecutive failures with no answer at all that end a run early. */
export const STOP_AFTER_FAILURES = 8;

/** edition: which printing the photo shows, for a card printed in more than one ("unknown" when its marks don't say).
 * editionCheck: the PHOTO_CHECK that decided it. */
export interface BackupEntry { url: string | null; checkedAt: string; /** The BACKUP_LOOKUP that asked. */ lookup?: number; edition?: PhotoEdition | "unknown"; editionCheck?: number }
/** backup: TCGdex's scan of the card, asked when PKMNPrices has none of this printing. */
export interface ImageEntry { url: string | null; checkedAt: string; edition?: PhotoEdition | "unknown"; editionCheck?: number; backup?: BackupEntry }
export interface ImageCacheDocument { version: 1; entries: Record<string, ImageEntry> }
export interface ImageCache {
    load(): Promise<ImageCacheDocument>;
    save(document: ImageCacheDocument): Promise<void>;
}

const ID = /^\d{1,12}$/;
function validEntry(value: unknown): value is ImageEntry {
    const entry = value as ImageEntry | null;
    return Boolean(entry) && typeof entry === "object" && typeof entry!.checkedAt === "string" && !Number.isNaN(Date.parse(entry!.checkedAt)) &&
        (entry!.url === null || pkmnCatalogImage(entry!.url) === entry!.url) &&
        (entry!.edition === undefined || ["first-edition", "unlimited", "shadowless", "unknown"].includes(entry!.edition)) &&
        (entry!.backup === undefined || validBackup(entry!.backup));
}
function validBackup(backup: BackupEntry | null): boolean {
    return Boolean(backup) && typeof backup === "object" && typeof backup!.checkedAt === "string" && !Number.isNaN(Date.parse(backup!.checkedAt)) &&
        (backup!.url === null || typeof backup!.url === "string" && isBackupImage(backup!.url)) &&
        (backup!.edition === undefined || ["first-edition", "unlimited", "shadowless", "unknown"].includes(backup!.edition));
}
function clean(value: unknown): ImageCacheDocument {
    const entries: Record<string, ImageEntry> = {};
    const raw = (value as ImageCacheDocument | null)?.version === 1 ? (value as ImageCacheDocument).entries : null;
    if (raw && typeof raw === "object") for (const [id, entry] of Object.entries(raw)) if (ID.test(id) && validEntry(entry)) entries[id] = entry;
    return { version: 1, entries };
}

/** images.json next to the snapshot: a SQL document under Azure SQL storage, like latest.json. */
export function createImageCache(directory = path.join(DATA_DIR, "movers")): ImageCache {
    const file = path.join(directory, "images.json");
    return {
        async load() {
            try { return clean(JSON.parse(await readDataFile(file, "utf8"))); }
            catch (error) {
                if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return { version: 1, entries: {} };
                throw error;
            }
        },
        async save(document) { await writeJsonAtomic(file, clean(document)); },
    };
}

/** The cards the page can show, best ranked first, each once. */
export function shownIds(snapshot: MoversSnapshot): string[] {
    const ids = new Set<string>();
    for (const window of MOVER_WINDOWS) for (const direction of MOVER_DIRECTIONS) {
        const rows = snapshot.lists[listKey(window, direction)];
        for (const floor of PRICE_FLOORS) {
            for (const row of rows.filter(row => row.price >= floor).slice(0, SHOWN_PER_LIST)) if (ID.test(row.tcgplayerId)) ids.add(row.tcgplayerId);
        }
    }
    return [...ids];
}

export type ImageLookup = (tcgplayerId: string) => Promise<string | null>;

export interface ImageRunCounts {
    shown: number;
    /** Cards whose picture (or recent miss) was already cached. */
    cached: number;
    /** PKMNPrices lookups made this run. */
    looked: number;
    found: number;
    missed: number;
    /** Lookups that failed (left for the next run, not cached). */
    failed: number;
    /** Cards left for a later run by the cap. */
    deferred: number;
    cap: number;
    /** Photos checked for the edition they show (WOTC cards printed in more than one). */
    editionChecks: number;
    /** Credits PKMNPrices reported for this run, when known. */
    credits: number | null;
    /** TCGdex backup lookups this run, the pictures they found, and the requests they made. */
    backupLooked?: number;
    backupFound?: number;
    backupCalls?: number;
    /** Edition checks that failed (e.g. before this revision may spend): the fill is tried again soon. */
    editionFailed?: number;
    /** After the run: the top 50 rows of each list (at $20 and up) without a picture, counted once per card. */
    stillMissing?: number;
}

/** One PKMNPrices summary row for a TCGplayer id: one credit at most. */
export function pkmnPricesImageLookup(get: (path: string, maxAgeHours?: number) => Promise<unknown> = pkmnPricesGet): ImageLookup {
    return async id => {
        const body = await get("/cards?" + new URLSearchParams({ tcg_player_id: id, per_page: "1", page: "1" }), 24 * 7) as { data?: unknown };
        if (!body || !Array.isArray(body.data)) throw new Error("PKMNPrices returned an unexpected card list.");
        const row = body.data[0] as { tcg_player_id?: unknown; image_url?: unknown } | undefined;
        if (!row || String(row.tcg_player_id) !== id) return null;
        return pkmnCatalogImage(row.image_url) ?? null;
    };
}

/**
 * Adds imageUrl to every row whose card has a cached picture of its printing, looking up the
 * shown cards the cache doesn't know yet (up to the cap). Returns the new
 * snapshot (same generatedAt) and what the run used. Never throws for one
 * card's failure; a failed lookup is retried next run.
 */
/** A reviewed scan of this exact printing (e.g. Fossil Lapras Unlimited), when one exists. */
export function verifiedPhoto(row: MoverRow): string | null {
    const edition = rowEdition(row);
    return edition && row.number ? printingPhoto({ name: nameWords(row.name), number: row.number, set: row.set, image: null }, edition) : null;
}
/** An edition decided by an older check is decided again, except a stamp it saw: it missed stamps but never made one up. */
function forgetOldChecks(document: ImageCacheDocument) {
    for (const entry of Object.values(document.entries)) for (const photo of [entry, entry.backup])
        if (photo && photo.edition !== "first-edition" && photo.editionCheck !== PHOTO_CHECK) delete photo.edition;
}
/** The picture a row shows: a reviewed scan, else PKMNPrices', else TCGdex's, each only when it shows the row's edition. */
function pictureFor(row: MoverRow, entry: ImageEntry | undefined): string | null {
    const edition = rowEdition(row);
    const fits = (url: string | null | undefined, shows: string | undefined) => url && (!edition || shows === edition) ? url : null;
    return verifiedPhoto(row) ?? fits(entry?.url, entry?.edition) ?? fits(deadPictureScan(entry?.backup?.url ?? undefined)?.large ?? entry?.backup?.url, entry?.backup?.edition);
}

export async function resolveMoverImages(snapshot: MoversSnapshot, options: {
    cache?: ImageCache; lookup?: ImageLookup; label?: PhotoLabel; log?: LogWrongEdition; now?: () => Date; concurrency?: number;
    /** TCGdex by default; tests that stub the PKMNPrices lookup get no backup unless they pass one. */
    backup?: BackupLookup | null;
} = {}): Promise<{ snapshot: MoversSnapshot; counts: ImageRunCounts; changed: boolean }> {
    const cache = options.cache ?? createImageCache();
    const now = options.now ?? (() => new Date());
    const document = await cache.load();
    forgetOldChecks(document);
    const ids = shownIds(snapshot);
    const time = now().getTime();
    const known = (id: string) => {
        const entry = document.entries[id];
        return Boolean(entry) && (entry!.url !== null || time - Date.parse(entry!.checkedAt) < MISS_RETRY_MS);
    };
    const todo = ids.filter(id => !known(id));
    const cached = ids.length - todo.length;
    // The first fill (cache knows under half the shown cards) may look up more.
    const cap = cached < ids.length / 2 ? FIRST_FILL_CAP : LOOKUP_CAP;
    const batch = todo.slice(0, cap);
    const counts: ImageRunCounts = { shown: ids.length, cached, looked: 0, found: 0, missed: 0, failed: 0, deferred: todo.length - batch.length, cap, editionChecks: 0, credits: null };

    // The shown rows of each card, for the backup lookup and for deciding whether one is needed.
    const shownSet = new Set(ids);
    const rowsOf = new Map<string, MoverRow[]>();
    for (const rows of Object.values(snapshot.lists)) for (const row of rows) if (shownSet.has(row.tcgplayerId)) (rowsOf.get(row.tcgplayerId) ?? rowsOf.set(row.tcgplayerId, []).get(row.tcgplayerId)!).push(row);
    const backup = options.backup === undefined ? (options.lookup ? null : tcgdexImageLookup()) : options.backup;
    const backupKnown = (id: string) => {
        const entry = document.entries[id]?.backup;
        return Boolean(entry) && (entry!.url !== null || entry!.lookup === BACKUP_LOOKUP && time - Date.parse(entry!.checkedAt) < MISS_RETRY_MS);
    };
    // A new card asks both sources at once; a cached card asks TCGdex only when a shown row still lacks a picture.
    const inBatch = new Set(batch);
    const backupBatch = backup ? ids.filter(id => !backupKnown(id) &&
        (inBatch.has(id) || (!todo.includes(id) && rowsOf.get(id)!.some(row => !pictureFor(row, document.entries[id]))))).slice(0, cap) : [];
    const backupSet = new Set(backupBatch);
    counts.backupLooked = 0; counts.backupFound = 0;
    const askBackup = async (id: string) => {
        const row = rowsOf.get(id)![0]!;
        counts.backupLooked!++;
        try {
            const url = await backup!(row);
            const entry = document.entries[id];
            const value: BackupEntry = { url, checkedAt: now().toISOString(), lookup: BACKUP_LOOKUP };
            if (entry) entry.backup = value; else document.entries[id] = { url: null, checkedAt: new Date(0).toISOString(), backup: value };
            if (url) counts.backupFound!++;
        } catch { /* tried again next run */ }
    };

    const searchId = randomUUID();
    let saving: Promise<void> = Promise.resolve();
    const run = async () => {
        const lookup = options.lookup ?? pkmnPricesImageLookup();
        let next = 0;
        const worker = async () => {
            // Stop early when the provider refuses every call (e.g. spending not yet enabled on a
            // fresh revision): failures aren't cached, so the next run tries them all again.
            while (next < batch.length && !(counts.failed >= STOP_AFTER_FAILURES && counts.found + counts.missed === 0)) {
                const id = batch[next++]!;
                counts.looked++;
                // TCGdex is asked at the same time, not after PKMNPrices answers.
                const second = backupSet.has(id) ? askBackup(id) : null;
                try {
                    const url = await lookup(id);
                    await second;
                    document.entries[id] = { ...document.entries[id]?.backup ? { backup: document.entries[id]!.backup } : {}, url, checkedAt: now().toISOString() };
                    if (url) counts.found++; else counts.missed++;
                    // Keep progress every 25 answers, so a restart mid-fill doesn't pay for them again.
                    if ((counts.found + counts.missed) % SAVE_EVERY === 0) saving = saving.then(() => cache.save(document)).catch(() => {});
                } catch { counts.failed++; await second; }
            }
        };
        await Promise.all(Array.from({ length: Math.min(options.concurrency ?? 4, batch.length) }, worker));
        counts.deferred += batch.length - counts.looked;
        if (!options.lookup) {
            const summary = await priceResearchSummary(searchId).catch(() => null);
            counts.credits = summary ? summary.reportedCredits || summary.returnedRows : null;
        }
    };
    // One accounted PKMNPrices scope per run; each lookup's worst case is one credit.
    if (batch.length) await withProviderContext({ searchId, creditCap: cap, feature: "movers-pictures" }, run);
    await saving;
    // Cards PKMNPrices already answered, but whose rows still have no picture: TCGdex only.
    const rest = backupBatch.filter(id => !inBatch.has(id));
    let nextRest = 0;
    await Promise.all(Array.from({ length: Math.min(options.concurrency ?? 4, rest.length) }, async () => { while (nextRest < rest.length) await askBackup(rest[nextRest++]!); }));
    if (backup && "calls" in backup) counts.backupCalls = (backup as { calls: () => number }).calls();

    // A picture shown on a two-edition card's row is checked once for the edition it shows.
    // A failed check is not saved, so the next run tries again; until then the row keeps its placeholder.
    const label = options.label ?? labelCatalogPhoto;
    const unlabeled = new Map<string, string>(), shown = new Set(ids);
    for (const rows of Object.values(snapshot.lists)) for (const row of rows) {
        const entry = document.entries[row.tcgplayerId];
        if (entry?.url && entry.edition === undefined && shown.has(row.tcgplayerId) && rowEdition(row)) unlabeled.set(row.tcgplayerId, row.set);
    }
    const log = options.log ?? logWrongEdition;
    for (const [id, set] of unlabeled) {
        const entry = document.entries[id]!;
        try { entry.edition = await label(entry.url!, set) ?? "unknown"; entry.editionCheck = PHOTO_CHECK; counts.editionChecks++; }
        catch (error) { counts.editionFailed = (counts.editionFailed ?? 0) + 1; console.warn(`Movers photo edition check failed for ${entry.url}: ${error instanceof Error ? error.message : String(error)}`); continue; }
        // Each printing of this product the photo doesn't show goes on the wrong-edition list (once, when checked).
        const wrong = new Map<PhotoEdition, MoverRow>();
        for (const rows of Object.values(snapshot.lists)) for (const row of rows) {
            const wanted = row.tcgplayerId === id ? rowEdition(row) : null;
            if (wanted && wanted !== entry.edition && !wrong.has(wanted)) wrong.set(wanted, row);
        }
        for (const [wanted, row] of wrong) await log({ url: entry.url!, name: row.name, set: row.set, number: row.number ?? "", tcgplayerId: id, wanted, shows: entry.edition, where: "movers" });
    }
    // A TCGdex scan is checked the same way, only for a two-edition card whose rows still lack a picture.
    for (const [id, rows] of rowsOf) {
        const entry = document.entries[id];
        if (!entry?.backup?.url || entry.backup.edition !== undefined || !rows.some(row => rowEdition(row) && !pictureFor(row, entry))) continue;
        try { entry.backup.edition = await label(entry.backup.url, rows[0]!.set) ?? "unknown"; entry.backup.editionCheck = PHOTO_CHECK; counts.editionChecks++; }
        catch (error) { counts.editionFailed = (counts.editionFailed ?? 0) + 1; console.warn(`Movers photo edition check failed for ${entry.backup.url}: ${error instanceof Error ? error.message : String(error)}`); }
    }
    if (counts.found || counts.missed || counts.editionChecks || counts.backupLooked) await cache.save(document);

    let changed = false;
    const lists = {} as MoversSnapshot["lists"];
    for (const [key, rows] of Object.entries(snapshot.lists) as [keyof MoversSnapshot["lists"], MoversSnapshot["lists"][keyof MoversSnapshot["lists"]]][]) {
        lists[key] = rows.map(row => {
            const url = pictureFor(row, document.entries[row.tcgplayerId]) ?? undefined;
            if (url === row.imageUrl) return row;
            changed = true;
            const { imageUrl: _old, ...rest } = row;
            return url ? { ...rest, imageUrl: url } : rest;
        });
    }
    const blank = new Set<string>();
    for (const rows of Object.values(lists)) for (const row of rows.slice(0, 50)) if (!row.imageUrl) blank.add(row.tcgplayerId);
    counts.stillMissing = blank.size;
    return { snapshot: changed ? { ...snapshot, lists } : snapshot, counts, changed };
}

export function imageCountsText(counts: ImageRunCounts): string {
    return `${counts.shown} cards shown, ${counts.cached} already cached, ${counts.looked} PKMNPrices lookups (cap ${counts.cap}): ` +
        `${counts.found} pictures, ${counts.missed} without one, ${counts.failed} failed, ${counts.deferred} left for later, ` +
        `${counts.editionChecks} photos checked for their edition${counts.editionFailed ? ` (${counts.editionFailed} checks failed, retried soon)` : ""}; ` +
        `${counts.stillMissing ?? "?"} cards in the top 50s still without a picture; TCGdex backup: ${counts.backupLooked ?? 0} cards, ${counts.backupFound ?? 0} pictures, ${counts.backupCalls ?? 0} requests; ` +
        `credits ${counts.credits ?? "unknown"}.`;
}

/** True when a boot-time fill is worth trying: a shown card lacks a picture, or has one an older edition check may have allowed. */
export function missingImages(snapshot: MoversSnapshot): boolean {
    const shown = new Set(shownIds(snapshot));
    return Object.values(snapshot.lists).some(rows => rows.some(row => shown.has(row.tcgplayerId) && (!row.imageUrl || rowEdition(row))));
}
