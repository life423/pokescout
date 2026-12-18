import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { writeJsonAtomic } from "../lib/atomic-json.ts";
import { DATA_DIR } from "../lib/paths.ts";
import { trackSharedWork } from "../lib/shared-work.ts";
import { withFileLease } from "../lib/file-lease.ts";
import { createKeyedLock } from "../lib/keyed-lock.ts";
import { StorageUnavailableError } from "../storage/config.ts";

const week = 7 * 86400_000;
const locked = createKeyedLock();
const fingerprint = (text: string) => createHash("sha256").update(text).digest("hex");
type Entry = { savedAt: string; data: unknown; sellerExpiresAt?: number };
type Receipt = { id: string; identifiers: string[]; received: number; pending: boolean };
type Fields = Record<string, unknown>;
const expiry = new WeakMap<object, number>();

function identifiers(seller: Fields) {
    const keys: string[] = [];
    for (const field of ["username", "userId", "eiasToken"]) {
        const value = seller[field];
        if (typeof value === "string" && value.trim()) {
            keys.push(fingerprint(field + ":" + (field === "username" ? value.trim().toLowerCase() : value)));
        }
    }
    return keys;
}

// The same seller can occur in raw Browse pages, details, inventories,
// refreshedTerms and listingSnapshot. Never match free text or app logins.
function sellerParents(data: unknown, parents: Fields[] = [], seen = new WeakSet<object>()): Fields[] {
    if (data && typeof data === "object" && !seen.has(data)) {
        seen.add(data);
        for (const [key, value] of Object.entries(data)) {
            if (key === "seller" && value && typeof value === "object") parents.push(data as Fields);
            else if (value && typeof value === "object") sellerParents(value, parents, seen);
        }
    }
    return parents;
}
function scrub(entry: Entry, blocked: Set<string>, now: number, parents = sellerParents(entry.data)) {
    const expires = Math.min(entry.sellerExpiresAt ?? Infinity, Date.parse(entry.savedAt) + week);
    if (!Number.isFinite(expires)) throw new StorageUnavailableError("Invalid seller cache expiry.");
    let removed = 0;
    for (const parent of parents) {
        const seller = parent.seller as Fields;
        if (now >= expires || (blocked.size && identifiers(seller).some(id => blocked.has(id)))) {
            parent.seller = null;
            removed++;
        } else expiry.set(seller, Math.min(expiry.get(seller) ?? expires, expires));
    }
    return removed;
}
const blockedKeys = (rows: Receipt[]) => new Set(rows.flatMap(row => row.identifiers));
const hashPattern = /^[a-f0-9]{64}$/;

export function sellerPrivacy(directory: string, now = Date.now) {
    const journal = path.join(directory, ".ebay-deletions");
    const exclusive = <T>(work: () => Promise<T>) => locked(journal, () => withFileLease(journal, work, {
        timeoutError: () => new StorageUnavailableError("Seller privacy storage is busy."),
    }));
    async function receipts(): Promise<Receipt[]> {
        try {
            const rows: Receipt[] = JSON.parse(await fs.readFile(journal, "utf8"));
            if (!Array.isArray(rows) || rows.some(r => !r || !hashPattern.test(r.id) || !Array.isArray(r.identifiers) ||
                !r.identifiers.length || r.identifiers.some(id => !hashPattern.test(id)) ||
                !Number.isSafeInteger(r.received) || typeof r.pending !== "boolean")) throw new Error();
            return rows;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
            throw new StorageUnavailableError("Cannot verify seller deletion records.");
        }
    }

    return {
        // Persist only fingerprints. Pending work survives restarts. Keep completed
        // receipts for the cache lifetime to suppress retries and stale rewrites.
        accept(notificationId: string, data: Fields) {
            const id = fingerprint(notificationId), keys = identifiers(data);
            if (!keys.length) throw new Error("Missing eBay identity.");
            return exclusive(async () => {
                const rows = await receipts();
                if (rows.some(row => row.id === id)) return false;
                rows.push({ id, identifiers: keys, received: now(), pending: true });
                await writeJsonAtomic(journal, rows);
                return true;
            });
        },
        async redactLive(data: unknown) {
            const blocked = blockedKeys(await receipts());
            if (blocked.size) scrub({ data, savedAt: new Date(now()).toISOString() }, blocked, now());
        },
        async read(entry: Entry) {
            const parents = sellerParents(entry?.data);
            if (parents.length) scrub(entry, blockedKeys(await receipts()), now(), parents);
        },
        async write(file: string, entry: Entry) {
            const parents = sellerParents(entry.data);
            if (!parents.length) return writeJsonAtomic(file, entry);
            // Reusing a previously read seller in a fresh cache wrapper must
            // not extend its retention. Do not mutate the caller's objects.
            const sellerExpiresAt = parents.reduce((end, parent) =>
                Math.min(end, expiry.get(parent.seller as object) ?? end), now() + week);
            const copy = { ...entry, sellerExpiresAt, data: structuredClone(entry.data) };
            await exclusive(async () => {
                scrub(copy, blockedKeys(await receipts()), now());
                await writeJsonAtomic(file, copy);
            });
        },
        async sweep(lookAheadMs = 0) {
            const rows = await receipts(), blocked = blockedKeys(rows), start = now();
            const pending = new Set(rows.filter(row => row.pending).map(row => row.id));
            await fs.mkdir(directory, { recursive: true });
            const files = (await fs.readdir(directory, { withFileTypes: true }))
                .filter(item => item.isFile() && /^[a-f0-9]{40}\.json$/.test(item.name));
            const cutoff = start + lookAheadMs;
            let removed = 0, failures = 0;
            async function clean(item: { name: string }) {
                const file = path.join(directory, item.name);
                try {
                    const raw = await fs.readFile(file, "utf8");
                    if (!raw.includes('"seller"') || !scrub(JSON.parse(raw), blocked, cutoff)) return;
                    // Re-read under the writers' lease so a concurrent refresh
                    // cannot be replaced by an older listing or paid assessment.
                    await exclusive(async () => {
                        const entry: Entry = JSON.parse(await fs.readFile(file, "utf8"));
                        const count = scrub(entry, blocked, cutoff);
                        if (count) await writeJsonAtomic(file, entry);
                        removed += count;
                    });
                } catch { failures++; }
            }
            // Bound both the work queue and the number of concurrent reads.
            const entries = files.values();
            await Promise.all(Array.from({ length: 8 }, async () => {
                for (const item of entries) await clean(item);
            }));
            if (failures) throw new StorageUnavailableError("Seller cleanup incomplete. Pending notifications retained for retry.");
            if (rows.some(row => row.pending || row.received + week <= start)) {
                await exclusive(async () => {
                    const current = await receipts();
                    for (const row of current) if (pending.has(row.id)) row.pending = false;
                    await writeJsonAtomic(journal, current.filter(row => row.pending || row.received + week > start));
                });
            }
            return { files: files.length, removed, processed: pending.size };
        },
    };
}

export const activeSellerPrivacy = sellerPrivacy(path.join(DATA_DIR, "price-cache"));

// Sweep one interval early to keep the seven-day upper bound while online.
// Startup catches downtime. Notifications can wake the same worker immediately.
export function scheduleSellerCleanup(signal: AbortSignal) {
    const interval = 3600_000;
    let running = false, requested = false, timer: NodeJS.Timeout;
    async function run() {
        let next = interval;
        try {
            while (requested && !signal.aborted) {
                requested = false;
                const result = await activeSellerPrivacy.sweep(interval);
                if (result.removed || result.processed) console.log("Seller cleanup completed", result);
            }
        } catch {
            console.error("Seller cleanup incomplete. Retrying in one minute.");
            next = 60_000;
        } finally {
            running = false;
            if (!signal.aborted) timer = setTimeout(wake, next).unref();
        }
    }
    function wake() {
        if (signal.aborted) return;
        requested = true;
        if (running) return;
        clearTimeout(timer);
        running = true;
        void trackSharedWork(run());
    }
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    wake();
    return wake;
}
