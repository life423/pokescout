import path from "node:path";
import { randomUUID } from "node:crypto";
import { DATA_DIR } from "../lib/paths.ts";
import { writeJsonAtomic } from "../lib/atomic-json.ts";
import { readDataFile } from "../storage/data-file.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { pkmnPricesGet } from "../pricing/pkmnprices.ts";
import { priceResearchSummary } from "../pricing/research-budget.ts";
import { pkmnCatalogImage } from "../search/pkmnprices-catalog.ts";
import { labelCatalogPhoto, type PhotoLabel } from "../search/catalog-photo-edition.ts";
import { logWrongEdition, type LogWrongEdition } from "../search/wrong-edition-log.ts";
import { isTwoEditionSet, type PhotoEdition } from "../../shared/catalog-photo.ts";
import { MOVER_DIRECTIONS, MOVER_WINDOWS, listKey, type MoverRow, type MoversSnapshot } from "../../shared/movers/types.ts";

// Card pictures for the Movers lists, from PKMNPrices only. JustTCG has no
// image field. Each card is looked up by its TCGplayer id at most once: a hit
// is kept for good, a miss is retried after a week. Only cards the page can
// show are looked up: the first 100 of each list at each price floor.
// One TCGplayer product covers both editions of a WOTC card (1st Edition and
// Unlimited are printings of it), but its one photo shows one of them. A photo
// of such a card is checked once for its edition and shown only on that row.

export const SHOWN_PER_LIST = 100;
export const PRICE_FLOORS = [20, 50, 100, 250, 500];
export const MISS_RETRY_MS = 7 * 24 * 60 * 60_000;
/** Most PKMNPrices lookups in one run, once the cache holds most cards. */
export const LOOKUP_CAP = 150;
/** The cap while the cache is still mostly empty (the first fill). */
export const FIRST_FILL_CAP = 700;
/** Answers between progress saves during a fill. */
export const SAVE_EVERY = 25;
/** Consecutive failures with no answer at all that end a run early. */
export const STOP_AFTER_FAILURES = 8;

/** edition: which printing the photo shows, for a card printed in more than one ("unknown" when its marks don't say). */
export interface ImageEntry { url: string | null; checkedAt: string; edition?: PhotoEdition | "unknown" }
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
        (entry!.edition === undefined || ["first-edition", "unlimited", "shadowless", "unknown"].includes(entry!.edition));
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

/** The edition a row's printing is, for a set printed in more than one; null otherwise. */
export function rowEdition(row: Pick<MoverRow, "set" | "printing">): PhotoEdition | null {
    if (!isTwoEditionSet(row.set)) return null;
    if (/\b(?:1st|first)\s+edition\b/i.test(row.printing)) return "first-edition";
    return /\bshadowless\b/i.test(row.set) ? "shadowless" : "unlimited";
}

/**
 * Adds imageUrl to every row whose card has a cached picture of its printing, looking up the
 * shown cards the cache doesn't know yet (up to the cap). Returns the new
 * snapshot (same generatedAt) and what the run used. Never throws for one
 * card's failure; a failed lookup is retried next run.
 */
export async function resolveMoverImages(snapshot: MoversSnapshot, options: {
    cache?: ImageCache; lookup?: ImageLookup; label?: PhotoLabel; log?: LogWrongEdition; now?: () => Date; concurrency?: number;
} = {}): Promise<{ snapshot: MoversSnapshot; counts: ImageRunCounts; changed: boolean }> {
    const cache = options.cache ?? createImageCache();
    const now = options.now ?? (() => new Date());
    const document = await cache.load();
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
                try {
                    const url = await lookup(id);
                    document.entries[id] = { url, checkedAt: now().toISOString() };
                    if (url) counts.found++; else counts.missed++;
                    // Keep progress every 25 answers, so a restart mid-fill doesn't pay for them again.
                    if ((counts.found + counts.missed) % SAVE_EVERY === 0) saving = saving.then(() => cache.save(document)).catch(() => {});
                } catch { counts.failed++; }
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
    if (batch.length) await withProviderContext({ searchId, creditCap: cap }, run);
    await saving;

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
        try { entry.edition = await label(entry.url!, set) ?? "unknown"; counts.editionChecks++; }
        catch (error) { console.warn(`Movers photo edition check failed for ${entry.url}: ${error instanceof Error ? error.message : String(error)}`); continue; }
        // Each printing of this product the photo doesn't show goes on the wrong-edition list (once, when checked).
        const wrong = new Map<PhotoEdition, MoverRow>();
        for (const rows of Object.values(snapshot.lists)) for (const row of rows) {
            const wanted = row.tcgplayerId === id ? rowEdition(row) : null;
            if (wanted && wanted !== entry.edition && !wrong.has(wanted)) wrong.set(wanted, row);
        }
        for (const [wanted, row] of wrong) await log({ url: entry.url!, name: row.name, set: row.set, number: row.number ?? "", tcgplayerId: id, wanted, shows: entry.edition, where: "movers" });
    }
    if (counts.found || counts.missed || counts.editionChecks) await cache.save(document);

    let changed = false;
    const lists = {} as MoversSnapshot["lists"];
    for (const [key, rows] of Object.entries(snapshot.lists) as [keyof MoversSnapshot["lists"], MoversSnapshot["lists"][keyof MoversSnapshot["lists"]]][]) {
        lists[key] = rows.map(row => {
            const entry = document.entries[row.tcgplayerId];
            const edition = rowEdition(row);
            const url = (entry?.url && (!edition || entry.edition === edition) ? entry.url : null) ?? undefined;
            if (url === row.imageUrl) return row;
            changed = true;
            const { imageUrl: _old, ...rest } = row;
            return url ? { ...rest, imageUrl: url } : rest;
        });
    }
    return { snapshot: changed ? { ...snapshot, lists } : snapshot, counts, changed };
}

export function imageCountsText(counts: ImageRunCounts): string {
    return `${counts.shown} cards shown, ${counts.cached} already cached, ${counts.looked} PKMNPrices lookups (cap ${counts.cap}): ` +
        `${counts.found} pictures, ${counts.missed} without one, ${counts.failed} failed, ${counts.deferred} left for later, ` +
        `${counts.editionChecks} photos checked for their edition; ` +
        `credits ${counts.credits ?? "unknown"}.`;
}

/** True when a shown card lacks a picture, so a boot-time fill is worth trying. */
export function missingImages(snapshot: MoversSnapshot): boolean {
    const shown = new Set(shownIds(snapshot));
    return Object.values(snapshot.lists).some(rows => rows.some(row => shown.has(row.tcgplayerId) && !row.imageUrl));
}
