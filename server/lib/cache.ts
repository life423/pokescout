import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "./paths.ts";
import { replayIgnoresCacheAge } from "./dev-replay.ts";
import { saveInBackground } from "./shared-work.ts";
import { activeSellerPrivacy, sellerPrivacy } from "../ebay/seller-privacy.ts";
import { checkCacheKind } from "../storage/saved-files.ts";
import { storageBackend, readCacheEntry, readCacheEntries, writeCacheEntry, StorageUnavailableError } from "../storage/index.ts";

// Saved API responses and AI readings, so the same lookup isn't paid for
// (or rate-limited) twice. Each caller picks how long its answers last.
const CACHE_DIR = path.join(DATA_DIR, "price-cache");

/** How long, and how much of, a derived record is kept at hand. Unsaved ones are always kept. */
const RECENT_MS = 2 * 60_000, RECENT_CHARS = 16 * 1024 * 1024;

interface CacheEntry { key: string; savedAt: string; data: unknown }
interface CacheOptions {
    directory?: string;
    backend?: () => "file" | "azure-sql";
    sql?: { readCacheEntry(key: string): Promise<CacheEntry | null>; readCacheEntries?(keys: string[]): Promise<CacheEntry[]>; writeCacheEntry(entry: CacheEntry): Promise<void> };
    now?: () => number;
    /** Development replay serves saved answers whatever their age. */
    ignoreAge?: () => boolean;
}

const unreadable = (cause: unknown) => new StorageUnavailableError("Saved API or AI evidence could not be read. No replacement provider request is authorized.",
    { cause, ...(cause instanceof SyntaxError && { scope: "listing" as const }) });

// A confirmed missing/expired entry may need provider work. An unavailable or
// corrupt store must propagate instead of disguising itself as that cache miss.
export function createCacheStore({ directory = CACHE_DIR, backend = storageBackend,
    sql = { readCacheEntry, readCacheEntries, writeCacheEntry }, now = () => Date.now(), ignoreAge = replayIgnoresCacheAge }: CacheOptions = {}) {
    // The hourly cleanup goes by what its own instance saved.
    const privacy = directory === CACHE_DIR ? activeSellerPrivacy : sellerPrivacy(directory, now);
    function cacheFile(key: string): string {
        const name = createHash("sha1").update(key).digest("hex");
        return path.join(directory, `${name}.json`);
    }

    function value<T>(saved: unknown, key: string, maxAgeHours: number): T | null {
        const entry = saved as Partial<CacheEntry> | undefined;
        if (!entry || typeof entry !== "object" || Array.isArray(entry) ||
            entry.key !== undefined && entry.key !== key || typeof entry.savedAt !== "string" ||
            !Number.isFinite(Date.parse(entry.savedAt)) || !Object.hasOwn(entry, "data")) {
            throw new StorageUnavailableError("Saved API or AI evidence is invalid. Its original record was kept; no replacement provider request is authorized.");
        }
        const ageHours = (now() - Date.parse(entry.savedAt)) / 3600000;
        return ageHours >= 0 && (ageHours < maxAgeHours || maxAgeHours > 0 && ignoreAge()) ? entry.data as T : null;
    }

    async function sqlBatch(keys: string[]): Promise<(CacheEntry | null)[]> {
        const unique = [...new Set(keys)];
        const entries = await sql.readCacheEntries!(unique);
        const byKey = new Map<string, CacheEntry>();
        for (const entry of entries) {
            if (!entry || !unique.includes(entry.key) || byKey.has(entry.key))
                throw new StorageUnavailableError("The saved cache batch has an invalid identity. No replacement provider request was authorized.");
            byKey.set(entry.key, entry);
        }
        return keys.map(key => byKey.get(key) ?? null);
    }

    const pendingReads: { key: string; resolve(value: CacheEntry | null): void; reject(error: unknown): void }[] = [];
    let scheduled = false;
    async function flushReads() {
        scheduled = false;
        const pending = pendingReads.splice(0, 500);
        try {
            const entries = await sqlBatch(pending.map(read => read.key));
            pending.forEach((read, index) => read.resolve(entries[index]));
        } catch (error) { pending.forEach(read => read.reject(error)); }
        if (pendingReads.length && !scheduled) { scheduled = true; queueMicrotask(() => void flushReads()); }
    }
    function sqlRead(key: string): Promise<CacheEntry | null> {
        if (!sql.readCacheEntries) return sql.readCacheEntry(key);
        // Concurrent saved-evidence lookups share one SQL request. No persistent
        // memo is kept, so later price corrections and writes remain visible.
        return new Promise((resolve, reject) => {
            pendingReads.push({ key, resolve, reject });
            if (!scheduled) { scheduled = true; queueMicrotask(() => void flushReads()); }
        });
    }

    // Records worked out from saved answers, at hand while a listing is being checked. Each is read and saved
    // several times in a few seconds, and a trip to network storage can take longer than the work itself.
    // null: there was none.
    interface Recent { text: string | null; until: number; saving?: Promise<void> }
    const recent = new Map<string, Recent>();
    let recentChars = 0;
    function forget(key: string) {
        recentChars -= recent.get(key)?.text?.length ?? 0;
        recent.delete(key);
    }
    function remember(key: string, entry: Recent) {
        forget(key);
        recent.set(key, entry);
        recentChars += entry.text?.length ?? 0;
        for (const [oldest, { until, saving }] of recent) {
            if (recentChars <= RECENT_CHARS && until > now()) break;
            if (!saving && oldest !== key) forget(oldest);
        }
    }

    const store = {
        /** Like read, for records only this process writes: sees a save at once, before it reaches storage. */
        async readRecent<T = any>(key: string, maxAgeHours: number): Promise<T | null> {
            if (backend() !== "file") return store.read<T>(key, maxAgeHours);
            let known = recent.get(key);
            if (!known || !known.saving && known.until <= now()) {
                const text = await fs.readFile(cacheFile(key), "utf8").catch((error: NodeJS.ErrnoException) => {
                    if (error.code === "ENOENT") return null;
                    throw unreadable(error);
                });
                // A save that began during the read is newer than what was read.
                known = recent.get(key);
                if (!known || !known.saving && known.until <= now()) remember(key, known = { text, until: now() + RECENT_MS });
            }
            if (known.text === null) return null;
            let saved: CacheEntry;
            try { saved = JSON.parse(known.text); } catch (error) { forget(key); throw unreadable(error); }
            await privacy.read(saved);
            return value<T>(saved, key, maxAgeHours);
        },
        /** Saves a record that can be worked out again for free. File storage saves it in the background, in order. */
        async writeRecent(key: string, data: unknown): Promise<void> {
            if (backend() !== "file") return store.write(key, data);
            const entry = privacy.stamp({ key, savedAt: new Date(now()).toISOString(), data });
            const text = JSON.stringify(entry), previous = recent.get(key)?.saving;
            const saving = Promise.resolve(previous).catch(() => {}).then(() => privacy.write(cacheFile(key), JSON.parse(text)));
            const kept: Recent = { text, until: now() + RECENT_MS, saving };
            remember(key, kept);
            saveInBackground(saving.then(() => { kept.saving = undefined; }, error => {
                if (recent.get(key) === kept) forget(key);
                throw error;
            }), "A finished listing check could not be saved. It will be worked out again from the saved answers.");
        },
        async read<T = any>(key: string, maxAgeHours: number): Promise<T | null> {
            let saved: unknown;
            const selected = backend();
            if (selected === "azure-sql") saved = await sqlRead(key);
            else {
                try { saved = JSON.parse(await fs.readFile(cacheFile(key), "utf8")); }
                catch (error) {
                    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
                    throw unreadable(error);
                }
            }
            if (saved === null && selected === "azure-sql") return null;
            if (selected === "file") await privacy.read(saved as CacheEntry);
            return value<T>(selected === "azure-sql" ? structuredClone(saved) : saved, key, maxAgeHours);
        },
        async readMany<T = any>(keys: string[], maxAgeHours: number): Promise<(T | null)[]> {
            if (!keys.length) return [];
            if (backend() !== "azure-sql" || !sql.readCacheEntries) return Promise.all(keys.map(key => store.read<T>(key, maxAgeHours)));
            const entries = await sqlBatch(keys);
            return entries.map((entry, index) => entry === null ? null : structuredClone(value<T>(entry, keys[index], maxAgeHours)));
        },
        async write(key: string, data: unknown): Promise<void> {
            const entry = { key, savedAt: new Date(now()).toISOString(), data };
            if (backend() === "azure-sql") await sql.writeCacheEntry(entry);
            else await privacy.write(cacheFile(key), entry);
        },
    };
    return store;
}

const cache = createCacheStore();

// T is what was saved; the caller knows its shape.
export async function readCache<T = any>(key: string, maxAgeHours: number): Promise<T | null> {
    return cache.read<T>(key, maxAgeHours);
}

export async function readCacheMany<T = any>(keys: string[], maxAgeHours: number): Promise<(T | null)[]> {
    return cache.readMany<T>(keys, maxAgeHours);
}

export async function writeCache(key: string, data: unknown): Promise<void> {
    checkCacheKind(key);
    await cache.write(key, data);
}

/** For what is worked out from saved answers and only this process writes: a listing's review, or a card reading. */
export const readRecentCache = cache.readRecent;
export async function writeRecentCache(key: string, data: unknown): Promise<void> {
    checkCacheKind(key);
    await cache.writeRecent(key, data);
}
