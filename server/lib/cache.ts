import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "./paths.ts";
import { replayIgnoresCacheAge } from "./dev-replay.ts";
import { activeEnds, createEndGuard, expiredListingCopy, listingCacheKeyPattern, retainReview } from "../ebay/listing-expiry.ts";
import { sellerPrivacy } from "../ebay/seller-privacy.ts";
import { storageBackend, readCacheEntry, readCacheEntries, writeCacheEntry, StorageUnavailableError } from "../storage/index.ts";

// Saved API responses and AI readings, so the same lookup isn't paid for
// (or rate-limited) twice. Each caller picks how long its answers last.
const CACHE_DIR = path.join(DATA_DIR, "price-cache");

interface CacheEntry { key: string; savedAt: string; data: unknown }
interface CacheOptions {
    directory?: string;
    backend?: () => "file" | "azure-sql";
    sql?: { readCacheEntry(key: string): Promise<CacheEntry | null>; readCacheEntries?(keys: string[]): Promise<CacheEntry[]>; writeCacheEntry(entry: CacheEntry): Promise<void> };
    now?: () => number;
    /** Development replay serves saved answers whatever their age. */
    ignoreAge?: () => boolean;
    ends?: ReturnType<typeof createEndGuard>;
}

// A confirmed missing/expired entry may need provider work. An unavailable or
// corrupt store must propagate instead of disguising itself as that cache miss.
export function createCacheStore({ directory = CACHE_DIR, backend = storageBackend,
    sql = { readCacheEntry, readCacheEntries, writeCacheEntry }, now = () => Date.now(), ignoreAge = replayIgnoresCacheAge, ends = createEndGuard() }: CacheOptions = {}) {
    const privacy = sellerPrivacy(directory, now);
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
        const time = now();
        if (listingCacheKeyPattern.test(key) && (expiredListingCopy(key, entry.data, entry.savedAt, time) || ends.blocked(entry.data, time))) return null;
        const ageHours = (time - Date.parse(entry.savedAt)) / 3600000;
        return ageHours >= 0 && (ageHours < maxAgeHours || maxAgeHours > 0 && !listingCacheKeyPattern.test(key) && ignoreAge()) ? entry.data as T : null;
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

    async function load(key: string): Promise<CacheEntry | null> {
        if (backend() === "azure-sql") return sqlRead(key);
        try {
            const entry = JSON.parse(await fs.readFile(cacheFile(key), "utf8"));
            if (entry === null) throw new SyntaxError("Null cache entry");
            return entry;
        }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
            throw new StorageUnavailableError("Saved API or AI evidence could not be read. No replacement provider request is authorized.", { cause: error, ...(error instanceof SyntaxError && { scope: "listing" as const }) });
        }
    }
    const store = {
        async read<T = any>(key: string, maxAgeHours: number): Promise<T | null> {
            const saved = await load(key);
            if (saved === null) return null;
            if (backend() === "file") await privacy.read(saved);
            return value<T>(backend() === "azure-sql" ? structuredClone(saved) : saved, key, maxAgeHours);
        },
        async readMany<T = any>(keys: string[], maxAgeHours: number): Promise<(T | null)[]> {
            if (!keys.length) return [];
            if (backend() !== "azure-sql" || !sql.readCacheEntries) return Promise.all(keys.map(key => store.read<T>(key, maxAgeHours)));
            const entries = await sqlBatch(keys);
            return entries.map((entry, index) => entry === null ? null : structuredClone(value<T>(entry, keys[index], maxAgeHours)));
        },
        async write(key: string, data: unknown): Promise<void> {
            const time = now(), savedAt = new Date(time).toISOString();
            ends.observe(key, data, time);
            if (key.startsWith("private-listing-review:")) {
                const previous = await load(key);
                if (previous) value(previous, key, 0); // Validate even expired wrappers before replacing them.
                data = retainReview(data, previous?.data, time);
            }
            if (listingCacheKeyPattern.test(key) && ends.blocked(data, time)) data = null;
            else if (!key.startsWith("private-listing-review:") && expiredListingCopy(key, data, savedAt, time)) data = null;
            const entry = { key, savedAt, data };
            if (backend() === "azure-sql") await sql.writeCacheEntry(entry);
            else await privacy.write(cacheFile(key), entry);
        },
    };
    return store;
}

const cache = createCacheStore({ ends: activeEnds });

// T is what was saved; the caller knows its shape.
export async function readCache<T = any>(key: string, maxAgeHours: number): Promise<T | null> {
    return cache.read<T>(key, maxAgeHours);
}

export async function readCacheMany<T = any>(keys: string[], maxAgeHours: number): Promise<(T | null)[]> {
    return cache.readMany<T>(keys, maxAgeHours);
}

export async function writeCache(key: string, data: unknown): Promise<void> {
    await cache.write(key, data);
}
