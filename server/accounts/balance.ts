import path from "node:path";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { withFileLease } from "../lib/file-lease.ts";
import { isIP } from "node:net";
import { DATA_DIR } from "../lib/paths.ts";
import { jsonStore } from "../lib/json-store.ts";

// What each account may search, kept apart from provider spending, which
// records real provider dollars. Free searches reset at midnight Central.
// One free search per account, per browser, and a few per network each day,
// so extra Google accounts don't multiply the free searches.
const ZONE = "America/Chicago";
const REPEAT_WINDOW_MS = 12 * 60 * 60_000;
const KEEP_MS = 30 * 24 * 60 * 60_000;
const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
export const centralDay = (at: number) => dayFormat.format(at);
/** The first instant of the next Central day. */
export function nextCentralMidnight(at: number): number {
    const today = centralDay(at);
    let t = Math.floor(at / 3_600_000) * 3_600_000 + 3_600_000;
    while (centralDay(t) === today) t += 3_600_000;
    return t;
}

/** The network an address belongs to: the address itself for IPv4, its /64 for IPv6. Local addresses have none. */
export function networkOf(ip: string | null | undefined): string | null {
    if (!ip) return null;
    const address = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
    if (isIP(address) === 4) return /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.)/.test(address) ? null : address;
    if (isIP(address) !== 6 || address === "::1" || /^(fe80|fc|fd)/i.test(address)) return null;
    // Expand "::" so the first four groups are the /64 the household or phone owns.
    const [head, tail] = address.toLowerCase().split("::");
    const front = head ? head.split(":") : [], back = tail ? tail.split(":") : [];
    const groups = tail === undefined ? front : [...front, ...Array(8 - front.length - back.length).fill("0"), ...back];
    return groups.slice(0, 4).map(group => group.replace(/^0+(?=.)/, "")).join(":") + "::/64";
}

export type SearchKind = "free" | "paid" | "repeat" | "unlimited";
/** Why the free search was not given: the account used it, its browser or network did, or free searches are paused. */
export type FreeRefusal = "used" | "shared" | "paused";
export interface SearchOrigin { ip?: string | null; device?: string | null }
interface ChargeOptions extends SearchOrigin { freeAllowed?: boolean; unlimited?: boolean; prepared?: boolean }
interface AccountBalance {
    freeDay: string | null; paid: number; recent: Record<string, number>;
    /** Photo grades left from the last search spent on a pack of them (see chargePhotoGrade). */
    photoGrades?: number;
    pending?: { id: string; day: string; input: string };
}
interface Charge { accountId: string; kind: SearchKind; day: string; criteria: string; at: number; network?: string; device?: string; input?: string; findPreparation?: string }
interface Day { networks: Record<string, number>; devices: Record<string, number> }
// salt and days arrived after the first version; older files gain them on their next change.
interface Adjustment { adminAccountId: string; targetAccountId: string; delta: number; paid: number; at: number }
interface Book {
    adjustments?: Record<string, Adjustment>; version: 1; salt?: string;
    accounts: Record<string, AccountBalance>; searches: Record<string, Charge>; days?: Record<string, Day>;
    planning?: { at: number; accountId: string; network?: string }[];
}
export class PlanningBusyError extends Error {}
export class InvalidPlanError extends Error {}
/** Only streamed Find searches can be watched again. Older receipts and one-shot searches have no stream association. */
function matchingFind(book: Book, accountId: string, preparationId: string, criteria: string) {
    const first = book.searches[preparationId];
    if (first?.accountId !== accountId) return;
    if (first.criteria === criteria) return first.findPreparation === preparationId ? preparationId : undefined;
    // Another card can have started first under the same preparation.
    return Object.keys(book.searches).find(id => {
        const charge = book.searches[id];
        return charge.findPreparation === preparationId && charge.accountId === accountId && charge.criteria === criteria;
    });
}
const validBook = (value: unknown): value is Book => !!value && typeof value === "object" && (value as Book).version === 1 &&
    !!(value as Book).accounts && !!(value as Book).searches;

/** One search from the allowance buys this many in-person photo grades. */
export const photoGradesPerSearch = (env: NodeJS.ProcessEnv = process.env) => {
    const value = Number(env.POKESCOUT_GRADES_PER_SEARCH ?? 10);
    return Number.isSafeInteger(value) && value >= 1 && value <= 100 ? value : 10;
};

export class NoSearchesLeftError extends Error {
    constructor(readonly nextFreeAt: number, readonly reason: FreeRefusal) { super("No searches left today."); }
}

export function createBalanceStore(file = path.join(DATA_DIR, "accounts", "balance.json"), now = () => Date.now(),
    freePerNetwork = () => Number(process.env.POKESCOUT_FREE_PER_NETWORK ?? 3)) {
    const store = jsonStore<Book>(file, () => ({ version: 1, salt: randomBytes(16).toString("hex"), accounts: {}, searches: {}, days: {} }), validBook);
    // Separate app instances must agree on one preparation and one debit.
    const change = <R>(edit: (book: Book) => R) => withFileLease(file, () => store.change(edit),
        { timeoutError: () => new Error("Account balances are busy.") });
    const account = (book: Book, id: string) => book.accounts[id] ??= { freeDay: null, paid: 0, recent: {} };
    // Addresses and browser ids are kept only as salted hashes.
    const hashed = (book: Book, kind: string, value: string | null) => value && book.salt ? createHash("sha256").update(`${book.salt}:${kind}:${value}`).digest("hex").slice(0, 32) : undefined;
    const keys = (book: Book, origin: SearchOrigin) => ({ network: hashed(book, "network", networkOf(origin.ip)), device: hashed(book, "device", origin.device ?? null) });
    function freeState(book: Book, accountId: string, origin: SearchOrigin, at: number): FreeRefusal | null {
        const today = centralDay(at), day = book.days?.[today], { network, device } = keys(book, origin);
        if (book.accounts[accountId]?.freeDay === today) return "used";
        if (device && (day?.devices[device] ?? 0) >= 1) return "shared";
        if (network && (day?.networks[network] ?? 0) >= freePerNetwork()) return "shared";
        return null;
    }
    function startSearch(accountId: string, requestedId: string, criteria: string, options: ChargeOptions = {}, mode: "find" | "single" | "strict" = "strict") {
        return change(book => {
            const { freeAllowed = true, unlimited = false, prepared = false, ...origin } = options;
            const at = now(), today = centralDay(at), balance = account(book, accountId);
            if (prepared && mode === "find") {
                const existing = matchingFind(book, accountId, requestedId, criteria);
                if (existing) return { searchId: existing, kind: book.searches[existing].kind, existing: true };
            }
            const first = book.searches[requestedId];
            // A different card picked in another tab still needs its own admission and ID.
            const alternate = mode !== "strict" && prepared && first?.accountId === accountId && first.criteria !== criteria;
            const searchId = alternate ? randomUUID() : requestedId;
            const usePending = prepared && !alternate;
            if (book.searches[searchId] || usePending && (balance.pending?.id !== searchId || balance.pending.day !== today))
                throw new InvalidPlanError();
            const input = usePending ? balance.pending?.input : undefined;
            if (usePending) delete balance.pending;
            // Unlimited accounts are recorded only so their searches stay theirs.
            book.salt ??= randomBytes(16).toString("hex");
            const days = book.days ??= {};
            for (const [key, when] of Object.entries(balance.recent)) if (at - when >= REPEAT_WINDOW_MS) delete balance.recent[key];
            for (const [id, old] of Object.entries(book.searches)) if (at - old.at > KEEP_MS) delete book.searches[id];
            for (const day of Object.keys(days)) if (day !== today) delete days[day];
            const refusal = freeAllowed ? freeState(book, accountId, origin, at) : "paused";
            const { network, device } = keys(book, origin);
            let kind: SearchKind;
            if (unlimited) kind = "unlimited";
            else if (balance.recent[criteria] !== undefined) kind = "repeat";
            else if (refusal === null) {
                kind = "free"; balance.freeDay = today;
                const day = days[today] ??= { networks: {}, devices: {} };
                if (network) day.networks[network] = (day.networks[network] ?? 0) + 1;
                if (device) day.devices[device] = (day.devices[device] ?? 0) + 1;
            }
            else if (balance.paid > 0) { balance.paid--; kind = "paid"; }
            else throw new NoSearchesLeftError(nextCentralMidnight(at), refusal);
            if (kind === "paid" || kind === "free") balance.recent[criteria] = at;
            book.searches[searchId] = { accountId, kind, day: today, criteria, at, input, ...(kind === "free" && { network, device }),
                ...(prepared && mode === "find" && { findPreparation: requestedId }) };
            return { searchId, kind, existing: false };
        });
    }
    return {
        // Persist the adjustment and its audit receipt in the same atomic write.
        adjustPaid: (operationId: string, adminAccountId: string, targetAccountId: string, delta: number) => change(book => {
            if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(operationId) ||
                !Number.isSafeInteger(delta) || !delta || Math.abs(delta) > 500) throw new Error("Invalid adjustment");
            const receipts = book.adjustments ??= {};
            const prior = receipts[operationId];
            if (prior) {
                if (prior.adminAccountId !== adminAccountId || prior.targetAccountId !== targetAccountId || prior.delta !== delta)
                    throw new Error("Adjustment ID already used");
                return prior;
            }
            const balance = account(book, targetAccountId);
            balance.paid = Math.max(0, balance.paid + delta);
            return receipts[operationId] = { at: now(), adminAccountId, targetAccountId, delta, paid: balance.paid };
        }),
        snapshot: () => store.read(),
        async status(accountId: string, origin: SearchOrigin = {}) {
            const book = await store.read(), at = now();
            return { freeToday: freeState(book, accountId, origin, at) === null, paid: book.accounts[accountId]?.paid ?? 0,
                nextFreeAt: new Date(nextCentralMidnight(at)).toISOString() };
        },
        // Edits, retries and abandoned pickers share a single preparation allowance.
        // The client never gets a fresh budget by reloading or sending its own ID.
        prepare: (accountId: string, input: string, origin: SearchOrigin, unlimited: boolean) => change(book => {
            const at = now(), day = centralDay(at), balance = account(book, accountId);
            book.salt ??= randomBytes(16).toString("hex");
            const fingerprint = hashed(book, "input", input.trim().toLowerCase().replace(/\s+/g, " "))!;
            if (!unlimited && !balance.paid) {
                const refusal = freeState(book, accountId, origin, at);
                if (refusal && !Object.values(book.searches).some(s => s.accountId === accountId &&
                    s.input === fingerprint && Object.hasOwn(balance.recent, s.criteria) &&
                    at - balance.recent[s.criteria] < REPEAT_WINDOW_MS))
                    throw new NoSearchesLeftError(nextCentralMidnight(at), refusal);
            }
            const { network } = keys(book, origin);
            const recent = (book.planning ?? []).filter(item => at - item.at < 60_000);
            if (recent.filter(item => item.accountId === accountId).length >= 6 ||
                network && recent.filter(item => item.network === network).length >= 18) throw new PlanningBusyError();
            recent.push({ at, accountId, network });
            book.planning = recent;
            const id = balance.pending?.day === day ? balance.pending.id : randomUUID();
            balance.pending = { id, day, input: fingerprint };
            return id;
        }),
        /** Charges a search before it runs. A repeat of the same search within 12 hours is free. */
        charge: async (accountId: string, searchId: string, criteria: string, options?: ChargeOptions) =>
            (await startSearch(accountId, searchId, criteria, options)).kind,
        startSearch,
        async matchingFind(accountId: string, preparationId: string, criteria: string) {
            return matchingFind(await store.read(), accountId, preparationId, criteria);
        },
        /** Photo grades the account can still run without spending a search, and whether it could open another pack. */
        async photoGradeStatus(accountId: string, origin: SearchOrigin = {}) {
            const book = await store.read(), at = now(), balance = book.accounts[accountId];
            return { gradesLeft: balance?.photoGrades ?? 0, freeToday: freeState(book, accountId, origin, at) === null, paid: balance?.paid ?? 0,
                nextFreeAt: new Date(nextCentralMidnight(at)).toISOString() };
        },
        /** Charges one photo grade: from the open pack, or by spending a search (the free one first) on a new pack. */
        chargePhotoGrade: (accountId: string, gradeId: string, { freeAllowed = true, ...origin }: SearchOrigin & { freeAllowed?: boolean } = {}) => change(book => {
            const at = now(), today = centralDay(at), balance = account(book, accountId);
            if (book.searches[gradeId]) throw new InvalidPlanError();
            if ((balance.photoGrades ?? 0) > 0) { balance.photoGrades = balance.photoGrades! - 1; return { kind: "pack" as const, gradesLeft: balance.photoGrades }; }
            book.salt ??= randomBytes(16).toString("hex");
            const days = book.days ??= {};
            for (const day of Object.keys(days)) if (day !== today) delete days[day];
            const refusal = freeAllowed ? freeState(book, accountId, origin, at) : "paused";
            const { network, device } = keys(book, origin);
            let kind: SearchKind;
            if (refusal === null) {
                kind = "free"; balance.freeDay = today;
                const day = days[today] ??= { networks: {}, devices: {} };
                if (network) day.networks[network] = (day.networks[network] ?? 0) + 1;
                if (device) day.devices[device] = (day.devices[device] ?? 0) + 1;
            }
            else if (balance.paid > 0) { balance.paid--; kind = "paid"; }
            else throw new NoSearchesLeftError(nextCentralMidnight(at), refusal);
            balance.photoGrades = photoGradesPerSearch() - 1;
            book.searches[gradeId] = { accountId, kind, day: today, criteria: "photo-grade-pack", at, ...(kind === "free" && { network, device }) };
            return { kind, gradesLeft: balance.photoGrades };
        }),
        owner: async (searchId: string) => (await store.read()).searches[searchId]?.accountId ?? null,
    };
}
export type BalanceStore = ReturnType<typeof createBalanceStore>;
