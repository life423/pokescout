import { activeEnds, expiredListingCopy, listingCacheKeyPattern, listingCopyEnds, retainReview } from "./listing-expiry.ts";
import { purgeObservations } from "../db/observations.ts";
import { identifiers, notice, validNotice, type Notice } from "./deletion-notice.ts";
import type { Stats } from "node:fs";
import fs from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import path from "node:path";
import { writeJsonAtomic } from "../lib/atomic-json.ts";
import { DATA_DIR } from "../lib/paths.ts";
import { trackSharedWork } from "../lib/shared-work.ts";
import { withFileLease } from "../lib/file-lease.ts";
import { createKeyedLock } from "../lib/keyed-lock.ts";
import { queuedWrites } from "../lib/queued-writes.ts";
import { StorageUnavailableError } from "../storage/config.ts";

const week = 7 * 86400_000;
const locked = createKeyedLock();
type Entry = { key?: string; savedAt: string; data: unknown; sellerExpiresAt?: number };
type Receipt = { id: string; identifiers: string[]; received: number; pending: boolean; purgeConfirmed?: true };
type Fields = Record<string, unknown>;
// What the last read of a cache file found: its modified time, its size, and
// when its seller or listing details are due to go (null when it has neither).
type Checked = [mtimeMs: number, size: number, due: number | null];
// Raise this whenever the rules for what must go change, so that every
// file is read again.
const CHECKED_VERSION = 2;
const expiry = new WeakMap<object, number>();
const writes = queuedWrites<{ file: string; entry: Entry; clock: () => number; failure?: { error: unknown } }>(16);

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
const sellerExpiry = (entry: Entry) => Math.min(entry.sellerExpiresAt ?? Infinity, Date.parse(entry.savedAt) + week);
function scrub(entry: Entry, blocked: Set<string>, now: number, parents = sellerParents(entry.data)) {
    const expires = sellerExpiry(entry);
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

export function sellerPrivacy(directory: string, now = Date.now, purge = purgeObservations) {
    const journal = path.join(directory, ".ebay-deletions");
    const lease = <T>(work: () => Promise<T>) => locked(journal, () => withFileLease(journal, work, {
        timeoutError: () => new StorageUnavailableError("Seller privacy storage is busy."),
    }));
    function exclusive<T>(work: () => Promise<T>) {
        writes.seal(journal);
        return lease(work);
    }
    async function receipts(): Promise<Receipt[]> {
        try {
            const rows: Receipt[] = JSON.parse(await fs.readFile(journal, "utf8"));
            if (!Array.isArray(rows) || rows.some(r => !validNotice(r) ||
                !Number.isSafeInteger(r.received) || typeof r.pending !== "boolean")) throw new Error();
            return rows;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
            throw new StorageUnavailableError("Cannot verify seller deletion records.");
        }
    }

    // Most cache files never change, so a routine pass only reads those that
    // are new, changed or due. The record is saved because every deployment
    // starts a new pass. It holds file facts only, never anything about a seller.
    const checkedFile = path.join(directory, ".seller-scan");
    let checked: Promise<Map<string, Checked>> | undefined;
    async function loadChecked() {
        try {
            const saved = JSON.parse(await fs.readFile(checkedFile, "utf8"));
            if (saved.version === CHECKED_VERSION) return new Map(Object.entries<Checked>(saved.files));
        } catch { /* Missing or unreadable: read every file again. */ }
        return new Map<string, Checked>();
    }

    // Persist fingerprints only. A redelivery after a crash or lost queue
    // acknowledgment can safely retry the same pending work.
    function acceptNotice(input: Notice) {
        if (!validNotice(input)) throw new Error("Invalid eBay deletion notice.");
        const { id, identifiers } = input;
        return exclusive(async () => {
            const rows = await receipts();
            if (rows.some(row => row.id === id)) return false;
            rows.push({ id, identifiers, received: now(), pending: true });
            await writeJsonAtomic(journal, rows);
            return true;
        });
    }

    return {
        acceptNotice,
        accept: (notificationId: string, data: Fields) => acceptNotice(notice(notificationId, data)),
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
            // The expiry sweep rechecks under this lease. Include sellerless
            // copies so it cannot overwrite a concurrent inventory refresh.
            if (!parents.length) {
                if (!entry.key || !listingCacheKeyPattern.test(entry.key)) return writeJsonAtomic(file, entry);
                return exclusive(() => writeJsonAtomic(file, entry.data === null ? { savedAt: entry.savedAt, data: null } : entry));
            }
            // Reusing a previously read seller in a fresh cache wrapper must
            // not extend its retention. Do not mutate the caller's objects.
            const sellerExpiresAt = parents.reduce((end, parent) =>
                Math.min(end, expiry.get(parent.seller as object) ?? end), now() + week);
            const copy = { ...entry, sellerExpiresAt, data: structuredClone(entry.data) };
            const item = { file, entry: copy, clock: now, failure: undefined as { error: unknown } | undefined };
            await writes.enqueue(journal, item, take => lease(async () => {
                const batch = take();
                const blocked = blockedKeys(await receipts());
                // Never release the deletion lock while a sibling write is still in flight.
                await Promise.all(batch.map(async row => {
                    try {
                        scrub(row.entry, blocked, row.clock());
                        await writeJsonAtomic(row.file, row.entry);
                    } catch (error) { row.failure = { error }; }
                }));
            }), batch => !batch.some(row => row.file === file));
            if (item.failure) throw item.failure.error;
        },
        async sweep(lookAheadMs = 0, signal?: AbortSignal, yieldIfBusy?: () => Promise<void> | undefined) {
            signal?.throwIfAborted();
            const rows = await receipts(), blocked = blockedKeys(rows), start = now();
            // Older workers marked receipts complete even when SQL was missing.
            // Recheck surviving receipts once before trusting or aging them out.
            const pending = new Set(rows.filter(row => row.pending || row.purgeConfirmed !== true).map(row => row.id));
            // A missing database cannot certify erasure. Still scrub local copies
            // during outages, then propagate the failure before completing receipts.
            const [sql] = pending.size ? await Promise.allSettled([purge([...blocked])]) : [];
            // A routine pass may share the network directory with hundreds of
            // foreground writes. Never wait under a lock or defer a pending notice.
            const pause = pending.size ? undefined : yieldIfBusy;
            if (pause) await pause();
            signal?.throwIfAborted();
            await fs.mkdir(directory, { recursive: true });
            const known = await (checked ??= loadChecked());
            const cutoff = start + lookAheadMs;
            // Large network directories must yield between batches. A single readdir
            // can occupy a filesystem worker for minutes, even after shutdown.
            // Finish enumerating before modifying entries in the directory.
            const files: string[] = [], unread: { name: string; stat?: Stats }[] = [];
            // Look at each file just after it is listed, while a network
            // directory still has its details to hand.
            async function look(names: string[]) {
                await Promise.all(names.map(async name => {
                    const stat = await fs.stat(path.join(directory, name)).catch(() => undefined);
                    const last = known.get(name);
                    // A new deletion notice can name any seller, so it reads everything.
                    if (!pending.size && stat && last?.[0] === stat.mtimeMs && last[1] === stat.size &&
                        (last[2] === null || cutoff < last[2])) return;
                    unread.push({ name, stat });
                }));
            }
            let seen = 0, looked = 0;
            for await (const item of await fs.opendir(directory, { bufferSize: 128 })) {
                signal?.throwIfAborted();
                if (item.isFile() && /^[a-f0-9]{40}\.json$/.test(item.name)) files.push(item.name);
                // Few at a time, so a live search's own file reads never queue for long.
                if (files.length - looked >= 16) {
                    await look(files.slice(looked));
                    looked = files.length;
                }
                if (++seen % 128 === 0 && pause) await pause();
            }
            await look(files.slice(looked));
            let removed = 0, failures = 0, read = 0, learned = 0;
            const corrupt: string[] = [];
            // An unreadable cache entry cannot be served or cleaned, and must not
            // stall every other file. Skip it and name it in the log (never its contents).
            function parsed(raw: string, name: string): Entry | null {
                try {
                    const entry: Entry = JSON.parse(raw);
                    if (entry && typeof entry === "object" && Number.isFinite(sellerExpiry(entry))) return entry;
                } catch { /* reported below */ }
                corrupt.push(name);
                return null;
            }
            function expired(entry: Entry) {
                if (!entry.key || !entry.data) return false;
                if (entry.key.startsWith("private-listing-review:") && !(entry.data as { review?: unknown }).review) return false;
                return expiredListingCopy(entry.key, entry.data, entry.savedAt, start) ||
                    listingCacheKeyPattern.test(entry.key) && activeEnds.blocked(entry.data, start);
            }
            async function clean({ name, stat }: typeof unread[number]) {
                const file = path.join(directory, name);
                try {
                    read++;
                    // The details predate this read, so a write in between leaves an
                    // older time on record and the next pass reads the file again.
                    const remember = (due: number | null) => {
                        if (!stat) return;
                        known.set(name, [stat.mtimeMs, stat.size, due]);
                        learned++;
                    };
                    const raw = await fs.readFile(file, "utf8");
                    if (!raw.includes('"seller"') && !/"key"\s*:\s*"(?:private-listing-review|private-search-work|ebay:item|browse-page|raw-search-summaries|listing-identity-receipt):/.test(raw)) return remember(null);
                    const entry = parsed(raw, name);
                    if (!entry) return;
                    const parents = sellerParents(entry.data);
                    if (!expired(entry) && !scrub(entry, blocked, cutoff, parents)) {
                        const due = Math.min(parents.length ? sellerExpiry(entry) : Infinity, listingCopyEnds(entry.key, entry.data, entry.savedAt));
                        return remember(Number.isFinite(due) ? due : null);
                    }
                    // Re-read under the writers' lease so a concurrent refresh
                    // cannot be replaced by an older listing or paid assessment.
                    await exclusive(async () => {
                        const entry = parsed(await fs.readFile(file, "utf8"), name);
                        if (entry && expired(entry)) {
                            const data = entry.key?.startsWith("private-listing-review:") && !activeEnds.blocked(entry.data, start) ? retainReview(entry.data, null, start) : null;
                            await writeJsonAtomic(file, { savedAt: entry.savedAt, data });
                            return;
                        }
                        const count = entry ? scrub(entry, blocked, cutoff) : 0;
                        if (count) await writeJsonAtomic(file, entry);
                        removed += count;
                    });
                } catch { failures++; }
            }
            // Routine expiry leaves filesystem capacity for live searches.
            // Explicit deletion requests still use the full cleanup pool.
            const entries = unread.values();
            const readers = signal && !pending.size ? 2 : 8;
            await Promise.all(Array.from({ length: readers }, async () => {
                for (const entry of entries) {
                    const waiting = pause?.();
                    if (waiting) await waiting;
                    if (signal?.aborted) break;
                    await clean(entry);
                }
            }));
            // Save what was learned even when interrupted, so the next version
            // carries on from here. Losing the record only costs a slower pass.
            const present = new Set(files);
            for (const name of known.keys()) if (!present.has(name)) { known.delete(name); learned++; }
            if (learned) await writeJsonAtomic(checkedFile, { version: CHECKED_VERSION, files: Object.fromEntries(known) })
                .catch(() => console.warn("Seller cleanup could not save its record of checked files."));
            // Let in-flight atomic writes settle before shutdown. An interrupted
            // scan must never clear receipts. The successor scans on startup.
            signal?.throwIfAborted();
            if (corrupt.length) console.error(`Seller cleanup skipped ${corrupt.length} unreadable cache file(s): ${corrupt.slice(0, 5).join(", ")}${corrupt.length > 5 ? ", ..." : ""}`);
            if (sql?.status === "rejected") throw sql.reason;
            if (failures || (pending.size && corrupt.length))
                throw new StorageUnavailableError("Seller cleanup incomplete. Pending notifications retained for retry.");
            if (pending.size || rows.some(row => row.received + week <= start)) {
                await exclusive(async () => {
                    const current = await receipts();
                    for (const row of current) if (pending.has(row.id)) {
                        row.pending = false;
                        row.purgeConfirmed = true;
                    }
                    await writeJsonAtomic(journal, current.filter(row => row.pending || row.received + week > start));
                });
            }
            return { files: files.length, read, removed, processed: pending.size, skipped: corrupt.length };
        },
    };
}

export const activeSellerPrivacy = sellerPrivacy(path.join(DATA_DIR, "price-cache"));

// Sweep one interval early to keep the seven-day upper bound while online.
// Startup catches downtime. Notifications can wake the same worker immediately.
export function scheduleSellerCleanup(signal: AbortSignal, busy: () => boolean = () => false) {
    const interval = 3600_000;
    let running = false, requested = false, timer: NodeJS.Timeout, failures = 0;
    async function run() {
        let next = interval;
        try {
            while (requested && !signal.aborted) {
                requested = false;
                const started = performance.now();
                const result = await activeSellerPrivacy.sweep(interval, signal, cleanupYield(() => !requested && busy(), signal));
                failures = 0;
                const elapsedMs = Math.round(performance.now() - started);
                next = Math.max(60_000, interval - elapsedMs);
                console.info("seller-cleanup-ms", JSON.stringify({ elapsedMs, ...result }));
            }
        } catch {
            if (signal.aborted) return;
            // Each retry goes through the whole cache, so back off from one minute
            // up to the hourly interval while a problem persists.
            next = Math.min(interval, 60_000 * 2 ** failures++);
            console.error(`Seller cleanup incomplete. Retrying in ${Math.round(next / 60_000)} minute(s).`);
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

// Both readers share one pause. Limit the total per hourly pass even under
// back-to-back searches. Redaction on read and write is always immediate.
export function cleanupYield(busy: () => boolean, signal: AbortSignal,
    wait = () => delay(500, undefined, { signal }), clock = () => performance.now()) {
    let remaining = 120_000;
    let waiting: Promise<void> | undefined;
    async function pause() {
        const start = clock();
        console.info("Routine seller scan yielding to active search");
        try {
            do { await wait(); } while (!signal.aborted && clock() - start < remaining && busy());
        } catch (error) {
            // On shutdown let the sweep drain its other reader before it throws.
            if (!signal.aborted) throw error;
        } finally {
            remaining -= clock() - start;
            waiting = undefined;
            console.info("Routine seller scan resumed", { waitedMs: Math.round(clock() - start) });
        }
    }
    return () => waiting ?? (remaining > 0 && !signal.aborted && busy() ? waiting = pause() : undefined);
}
