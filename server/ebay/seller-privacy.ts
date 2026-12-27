import { purgeObservations } from "../db/observations.ts";
import { pastSearches } from "../history/store.ts";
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
type Entry = { savedAt: string; data: unknown; sellerExpiresAt?: number };
type Receipt = { id: string; identifiers: string[]; received: number; pending: boolean };
type Fields = Record<string, unknown>;
// What the last read of a cache file found: its modified time, its size, and
// when its seller details are due to go (null when it has none).
type Checked = [mtimeMs: number, size: number, due: number | null];
// Raise this whenever the rules for finding a seller change, so that every
// file is read again.
const CHECKED_VERSION = 1;
const hour = 3600_000;
// During an update the old version keeps saving for a few minutes. A listing
// made after this long has seen everything another version wrote.
const HANDOVER_MS = 15 * 60_000;
// Going through every file is a lot of work for hosted storage, so it happens once a day.
const LISTING_MS = 24 * hour;
/** A save keeps no seller with less time left than this, so the daily listing finds a file missing from the record before its seller is due, with half a day to spare for a long or interrupted one. */
export const SAVED_SELLER_MIN_MS = LISTING_MS + 12 * hour;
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

/** Everything saved outside the cache. A failure in one never skips the other. */
async function purgeElsewhere(sellers: string[]) {
    const results = await Promise.allSettled([purgeObservations(sellers), pastSearches().purgeSellers(sellers)]);
    const failed = results.find(result => result.status === "rejected");
    if (failed) throw failed.reason;
}

export function sellerPrivacy(directory: string, now = Date.now, saveEvery = 5_000, purge: (sellers: string[]) => Promise<void> = purgeElsewhere) {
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
    // Going through a large network directory is itself slow, so this version's
    // own saves are added as they happen, and the record says when it last
    // covered every file and when the last full listing began. A new version goes
    // by both, so an update never starts another listing of its own.
    const checkedFile = path.join(directory, ".seller-scan");
    const began = now();
    // Notices whose cache files are all clean, so a retry for the database alone
    // doesn't read every file again. Later saves are cleared as they are written.
    const filesDone = new Set<string>();
    let checked: Promise<Map<string, Checked>> | undefined, listedAt = -Infinity, completeAt = -Infinity;
    async function loadChecked() {
        try {
            const saved = JSON.parse(await fs.readFile(checkedFile, "utf8"));
            if (saved.version === CHECKED_VERSION) {
                const files = new Map(Object.entries<Checked>(saved.files));
                if (![...files.values()].every(Array.isArray)) throw new Error();
                if (saved.completeAt <= now()) completeAt = saved.completeAt;
                if (saved.listedAt <= now()) listedAt = saved.listedAt;
                return files;
            }
        } catch { /* Missing or unreadable: read every file again. */ }
        return new Map<string, Checked>();
    }
    // Only a listing finds what a replaced version saved after this one read the
    // record. Every save leaves enough time for the daily listing to do that. A
    // record without a listing time comes from a version whose saves didn't, so list
    // within an hour of it last being complete, until one starts after the handover.
    const settled = () => listedAt > -Infinity;
    const nextListing = () => settled() ? listedAt + LISTING_MS : completeAt + hour / 2;
    // Call only once the file is in place. A time of zero never matches the file
    // itself, so the next listing reads it.
    async function saved(file: string, entry: Entry) {
        const due = sellerParents(entry.data).length ? sellerExpiry(entry) : null;
        (await (checked ??= loadChecked())).set(path.basename(file), [0, 0, due]);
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
        /** What a save holds: with sellers in it, a copy that says when they must be gone. */
        stamp<T extends Entry>(entry: T): T {
            const parents = sellerParents(entry.data);
            if (!parents.length) return entry;
            // Reusing a previously read seller in a fresh cache wrapper must
            // not extend its retention. Do not mutate the caller's objects.
            const most = Math.min(entry.sellerExpiresAt ?? Infinity, now() + week), soon = now() + SAVED_SELLER_MIN_MS;
            const ends = parents.map(parent => Math.min(most, expiry.get(parent.seller as object) ?? most));
            const data = structuredClone(entry.data);
            // The copy has the same shape, so its sellers come in the same order.
            sellerParents(data).forEach((parent, i) => { if (ends[i] < soon) parent.seller = null; });
            const kept = ends.filter(end => end >= soon);
            return { ...entry, sellerExpiresAt: kept.length ? Math.min(...kept) : most, data };
        },
        async write(file: string, entry: Entry) {
            const copy = this.stamp(entry);
            if (copy === entry) return writeJsonAtomic(file, entry);
            const item = { file, entry: copy, clock: now, failure: undefined as { error: unknown } | undefined };
            await writes.enqueue(journal, item, take => lease(async () => {
                const batch = take();
                const blocked = blockedKeys(await receipts());
                // Never release the deletion lock while a sibling write is still in flight.
                await Promise.all(batch.map(async row => {
                    try {
                        scrub(row.entry, blocked, row.clock());
                        await writeJsonAtomic(row.file, row.entry);
                        void saved(row.file, row.entry);
                    } catch (error) { row.failure = { error }; }
                }));
            }), batch => !batch.some(row => row.file === file));
            if (item.failure) throw item.failure.error;
        },
        nextListing,
        // soleWriter: nothing outside this process saves here, apart from the
        // version it replaces, so most passes can go by the record alone.
        async sweep(lookAheadMs = 0, signal?: AbortSignal, yieldIfBusy?: (forMs: number) => Promise<void> | undefined, soleWriter = false) {
            signal?.throwIfAborted();
            const rows = await receipts(), blocked = blockedKeys(rows), start = now();
            const pending = new Set(rows.filter(row => row.pending).map(row => row.id));
            const urgent = [...pending].some(id => !filesDone.has(id));
            // The files are cleaned even while the database is down, but the notices stay pending until both are done.
            const purged = pending.size ? purge([...blocked]).then(() => true, () => false) : Promise.resolve(true);
            // A routine pass may share the network directory with hundreds of
            // foreground writes. Never wait under a lock or defer a pending notice.
            await fs.mkdir(directory, { recursive: true });
            const known = await (checked ??= loadChecked());
            const cutoff = start + lookAheadMs;
            // Everything on record that is due goes first, below, without waiting for anyone. What is left can wait
            // for a search once the record covers every file. During a handover the replaced version's last saves are
            // missing from it, so waiting ends an hour after it was last complete, however often updates restart this.
            const pauseUntil = soleWriter && settled() ? Infinity : soleWriter && completeAt > -Infinity ? completeAt + hour : start + 120_000;
            const pause = urgent || !yieldIfBusy ? undefined : () => yieldIfBusy(pauseUntil - now());
            // Large network directories must yield between batches. A single readdir
            // can occupy a filesystem worker for minutes, even after shutdown.
            // Finish enumerating before modifying entries in the directory.
            const cleaned = new Set<string>();
            const files: string[] = [], unread: { name: string; stat?: Stats; last?: Checked }[] = [];
            const listing = !soleWriter || urgent || start >= nextListing();
            // Look at each file just after it is listed, while a network
            // directory still has its details to hand.
            async function look(names: string[]) {
                await Promise.all(names.map(async name => {
                    if (cleaned.has(name)) return;
                    const stat = await fs.stat(path.join(directory, name)).catch(() => undefined);
                    const last = known.get(name);
                    // A new deletion notice can name any seller, so it reads everything.
                    if (!urgent && stat && last?.[0] === stat.mtimeMs && last[1] === stat.size &&
                        (last[2] === null || cutoff < last[2])) return;
                    unread.push({ name, stat, last });
                }));
            }
            let removed = 0, failures = 0, read = 0, learned = 0;
            const corrupt = new Set<string>();
            // An unreadable cache entry cannot be served or cleaned, and must not stall
            // the other files. Skip it and name it in the log (never its contents).
            function parsed(raw: string, name: string): Entry | null {
                try {
                    const entry: Entry = JSON.parse(raw);
                    if (entry && typeof entry === "object" && Number.isFinite(sellerExpiry(entry))) return entry;
                } catch { /* reported below */ }
                corrupt.add(name);
                return null;
            }
            async function clean({ name, stat, last }: typeof unread[number], recorded: boolean) {
                const file = path.join(directory, name);
                try {
                    read++;
                    // The details predate this read, so a write in between leaves an
                    // older time on record and the next pass reads the file again.
                    const remember = (due: number | null) => {
                        // Leave it alone if the file was saved again meanwhile.
                        if (!stat || known.get(name) !== last) return;
                        known.set(name, [stat.mtimeMs, stat.size, due]);
                        learned++;
                    };
                    const raw = await fs.readFile(file, "utf8");
                    if (!raw.includes('"seller"')) return remember(null);
                    const entry = parsed(raw, name);
                    if (!entry) return;
                    const parents = sellerParents(entry.data);
                    if (!scrub(entry, blocked, cutoff, parents)) return remember(parents.length ? sellerExpiry(entry) : null);
                    // Re-read under the writers' lease so a concurrent refresh
                    // cannot be replaced by an older listing or paid assessment.
                    await exclusive(async () => {
                        const entry = parsed(await fs.readFile(file, "utf8"), name);
                        const count = entry ? scrub(entry, blocked, cutoff) : 0;
                        if (count) {
                            await writeJsonAtomic(file, entry);
                            await saved(file, entry!);
                        }
                        removed += count;
                    });
                    cleaned.add(name);
                } catch (error) {
                    // A file on record can have been removed since.
                    if (recorded && (error as NodeJS.ErrnoException).code === "ENOENT") known.delete(name);
                    else failures++;
                }
            }
            // Losing the record only costs a slower pass, so a failed save never fails one.
            async function save() {
                learned = 0;
                await writeJsonAtomic(checkedFile, { version: CHECKED_VERSION, completeAt, ...settled() && { listedAt }, files: Object.fromEntries(known) })
                    .catch(() => console.warn("Seller cleanup could not save its record of checked files."));
            }
            // Routine expiry leaves filesystem capacity for live searches.
            // Explicit deletion requests still use the full cleanup pool.
            const readers = signal && !urgent ? 2 : 8;
            async function cleanUnread(recorded: boolean) {
                const entries = unread.splice(0).values();
                await Promise.all(Array.from({ length: readers }, async () => {
                    for (const entry of entries) {
                        const waiting = recorded ? undefined : pause?.();
                        if (waiting) await waiting;
                        if (signal?.aborted) break;
                        await clean(entry, recorded);
                        // The next version starts before this one stops, so it only
                        // benefits from what was already saved along the way.
                        if (learned >= saveEvery) await save();
                    }
                }));
            }
            // A deletion notice reads every file, so it needs no separate round for these.
            const due = urgent ? [] : [...known].filter(([, [, , due]]) => due !== null && cutoff >= due).map(([name]) => name);
            for (let i = 0; i < due.length; i += 16) await look(due.slice(i, i + 16));
            await cleanUnread(true);
            if (listing) {
                if (pause) await pause();
                signal?.throwIfAborted();
                let looked = 0;
                for await (const item of await fs.opendir(directory, { bufferSize: 128 })) {
                    signal?.throwIfAborted();
                    if (item.isFile() && /^[a-f0-9]{40}\.json$/.test(item.name)) files.push(item.name);
                    // Few at a time, so a live search's own file reads never queue for long.
                    if (files.length - looked >= 16) {
                        await look(files.slice(looked));
                        looked = files.length;
                        if (pause) await pause();
                    }
                }
                await look(files.slice(looked));
                await cleanUnread(false);
            }
            // Save the rest even when interrupted.
            const finished = !signal?.aborted && !failures;
            if (listing && finished) {
                if (settled() || start >= began + HANDOVER_MS) listedAt = start;
                // Anything saved since the listing began is not in it, so keep those.
                const present = new Set(files);
                for (const [name, [mtimeMs]] of known) if (mtimeMs && !present.has(name)) known.delete(name);
            }
            const complete = finished && (listing || settled());
            if (complete) completeAt = start;
            if (learned || removed || complete) await save();
            const elsewhere = await purged;
            // Let in-flight atomic writes settle before shutdown. An interrupted
            // scan must never clear receipts. The successor scans on startup.
            signal?.throwIfAborted();
            if (corrupt.size) console.error(`Seller cleanup skipped ${corrupt.size} unreadable cache file(s): ${[...corrupt].slice(0, 5).join(", ")}${corrupt.size > 5 ? ", ..." : ""}`);
            // An unreadable file may still name the seller, so it keeps a notice open too.
            const filesClean = !failures && !(urgent && corrupt.size);
            if (filesClean) for (const id of pending) filesDone.add(id);
            if (!elsewhere) console.error("Seller cleanup could not clear the database or saved searches.");
            if (!filesClean || !elsewhere) throw new StorageUnavailableError("Seller cleanup incomplete. Pending notifications retained for retry.");
            if (rows.some(row => row.pending || row.received + week <= start)) {
                await exclusive(async () => {
                    const current = await receipts();
                    for (const row of current) if (pending.has(row.id)) row.pending = false;
                    await writeJsonAtomic(journal, current.filter(row => row.pending || row.received + week > start));
                    for (const id of pending) filesDone.delete(id);
                });
            }
            return { files: listing ? files.length : known.size, listing, read, removed, processed: pending.size, skipped: corrupt.size };
        },
    };
}

export const activeSellerPrivacy = sellerPrivacy(path.join(DATA_DIR, "price-cache"));

/** The longest one pass may wait for searches, in all. */
const MAX_PAUSE_MS = 30 * 60_000;
/** After that, how long a pass may go slowly beside a search before it goes at full speed again. */
const MAX_SLOW_MS = hour;
/** Clear a seller this long before the seven days are up: the hour until the next pass, the longest pause and the slow stretch. */
export const CLEAR_AHEAD_MS = hour + MAX_PAUSE_MS + MAX_SLOW_MS;
// Sweep early to keep the seven-day upper bound while online.
// Startup catches downtime. Notifications can wake the same worker immediately.
export function scheduleSellerCleanup(signal: AbortSignal, busy: () => boolean = () => false, soleWriter = false) {
    const interval = hour;
    let running = false, requested = false, timer: NodeJS.Timeout, failures = 0;
    async function run() {
        let next = interval;
        try {
            while (requested && !signal.aborted) {
                requested = false;
                const started = performance.now();
                const result = await activeSellerPrivacy.sweep(CLEAR_AHEAD_MS, signal, cleanupYield(() => !requested && busy(), signal), soleWriter);
                failures = 0;
                const elapsedMs = Math.round(performance.now() - started);
                next = Math.max(60_000, Math.min(interval - elapsedMs, soleWriter ? activeSellerPrivacy.nextListing() - Date.now() : interval));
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

// Both readers share one pause. A search can run for many minutes and the scan
// slows it badly on a small server, so the scan may wait up to half an hour in
// all per hourly pass, even under back-to-back searches. When it may wait no longer, it rests three times as long as
// it works while a search runs, for up to an hour. Redaction on read and write is always immediate.
export function cleanupYield(busy: () => boolean, signal: AbortSignal,
    wait = () => delay(500, undefined, { signal }), clock = () => performance.now(),
    rest = (ms: number): Promise<unknown> => delay(ms, undefined, { signal })) {
    let remaining = MAX_PAUSE_MS, slowLeft = MAX_SLOW_MS, slowed = false, workingSince = clock();
    let waiting: Promise<void> | undefined;
    async function pause(forMs: number) {
        const start = clock(), most = Math.min(remaining, forMs);
        console.info("Routine seller scan yielding to active search");
        try {
            do { await wait(); } while (!signal.aborted && clock() - start < most && busy());
        } catch (error) {
            // On shutdown let the sweep drain its other reader before it throws.
            if (!signal.aborted) throw error;
        } finally {
            workingSince = clock();
            remaining -= workingSince - start;
            waiting = undefined;
            console.info("Routine seller scan resumed", { waitedMs: Math.round(clock() - start) });
        }
    }
    async function goSlowly() {
        if (!slowed) console.info("Routine seller scan slowed beside active search");
        slowed = true;
        const start = clock();
        try {
            // Time before the search began counts as work too, so no single rest is long.
            await rest(Math.min(3 * Math.min(start - workingSince, 1_000), slowLeft));
        } catch (error) {
            if (!signal.aborted) throw error;
        } finally {
            workingSince = clock();
            slowLeft -= workingSince - start;
            waiting = undefined;
        }
    }
    return (forMs = Infinity) => {
        if (waiting) return waiting;
        if (signal.aborted || !busy()) return undefined;
        if (Math.min(remaining, forMs) > 0) return waiting = pause(forMs);
        return slowLeft > 0 && forMs > -MAX_SLOW_MS ? waiting = goSlowly() : undefined;
    };
}
