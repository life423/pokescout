import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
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
interface AccountBalance { freeDay: string | null; paid: number; recent: Record<string, number> }
interface Charge { accountId: string; kind: SearchKind; day: string; criteria: string; at: number; refunded: boolean; refundedAt?: number; network?: string; device?: string }
interface Day { networks: Record<string, number>; devices: Record<string, number> }
// salt and days arrived after the first version; older files gain them on their next change.
interface Adjustment { adminAccountId: string; targetAccountId: string; delta: number; paid: number; at: number }
export function usesFreeBudget(kind: SearchKind) {
    return kind === "free" || kind === "repeat";
}
function budgetSearchIds(book: Book, day: string) {
    return Object.entries(book.searches).filter(([, charge]) => charge.day === day && usesFreeBudget(charge.kind)).map(([id]) => id);
}
interface Book { adjustments?: Record<string, Adjustment>; version: 1; salt?: string; accounts: Record<string, AccountBalance>; searches: Record<string, Charge>; days?: Record<string, Day> }
const validBook = (value: unknown): value is Book => !!value && typeof value === "object" && (value as Book).version === 1 &&
    !!(value as Book).accounts && !!(value as Book).searches;

export class NoSearchesLeftError extends Error {
    constructor(readonly nextFreeAt: number, readonly reason: FreeRefusal) { super("No searches left today."); }
}

export function createBalanceStore(file = path.join(DATA_DIR, "accounts", "balance.json"), now = () => Date.now(),
    freePerNetwork = () => Number(process.env.POKESCOUT_FREE_PER_NETWORK ?? 3)) {
    const store = jsonStore<Book>(file, () => ({ version: 1, salt: randomBytes(16).toString("hex"), accounts: {}, searches: {}, days: {} }), validBook);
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
    return {
        // Persist the adjustment and its audit receipt in the same atomic write.
        adjustPaid: (operationId: string, adminAccountId: string, targetAccountId: string, delta: number) => store.change(book => {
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
        /** Charges a search before it runs. A repeat of the same search within 12 hours is free. */
        charge: (accountId: string, searchId: string, criteria: string, { freeAllowed = true, unlimited = false, ...origin }: SearchOrigin & { freeAllowed?: boolean; unlimited?: boolean } = {}) => store.change(book => {
            const at = now(), today = centralDay(at), balance = account(book, accountId);
            // Unlimited accounts are recorded only so their searches stay theirs.
            if (unlimited) { book.searches[searchId] = { accountId, kind: "unlimited", day: today, criteria, at, refunded: false }; return "unlimited" as SearchKind; }
            book.salt ??= randomBytes(16).toString("hex");
            const days = book.days ??= {};
            for (const [key, when] of Object.entries(balance.recent)) if (at - when >= REPEAT_WINDOW_MS) delete balance.recent[key];
            for (const [id, old] of Object.entries(book.searches)) if (at - old.at > KEEP_MS) delete book.searches[id];
            for (const day of Object.keys(days)) if (day !== today) delete days[day];
            const refusal = freeAllowed ? freeState(book, accountId, origin, at) : "paused";
            const { network, device } = keys(book, origin);
            let kind: SearchKind;
            if (balance.recent[criteria] !== undefined) kind = "repeat";
            else if (refusal === null) {
                kind = "free"; balance.freeDay = today;
                const day = days[today] ??= { networks: {}, devices: {} };
                if (network) day.networks[network] = (day.networks[network] ?? 0) + 1;
                if (device) day.devices[device] = (day.devices[device] ?? 0) + 1;
            }
            else if (balance.paid > 0) { balance.paid--; kind = "paid"; }
            else throw new NoSearchesLeftError(nextCentralMidnight(at), refusal);
            if (kind !== "repeat") balance.recent[criteria] = at;
            book.searches[searchId] = { accountId, kind, day: today, criteria, at, refunded: false, ...(kind === "free" && { network, device }) };
            return kind;
        }),
        /** Gives a failed or empty search back. Safe to call more than once. */
        refund: (searchId: string) => store.change(book => {
            const charge = book.searches[searchId];
            if (!charge || charge.refunded) return false;
            charge.refunded = true;
            charge.refundedAt = now();
            const balance = account(book, charge.accountId), day = book.days?.[charge.day];
            if (charge.kind === "free" && balance.freeDay === charge.day) balance.freeDay = null;
            if (charge.kind === "free" && day) {
                if (charge.network && day.networks[charge.network]) day.networks[charge.network]--;
                if (charge.device && day.devices[charge.device]) day.devices[charge.device]--;
            }
            if (charge.kind === "paid") balance.paid++;
            if (charge.kind !== "repeat" && balance.recent[charge.criteria] === charge.at) delete balance.recent[charge.criteria];
            return true;
        }),
        owner: async (searchId: string) => (await store.read()).searches[searchId]?.accountId ?? null,
        freeSearchesToday: async () => budgetSearchIds(await store.read(), centralDay(now())),
        freeBudgetFor: async (id: string) => {
            const book = await store.read(), charge = book.searches[id];
            if (!charge || !usesFreeBudget(charge.kind)) return null;
            return { limit: Number(process.env.POKESCOUT_FREE_DAILY_USD ?? 25), searchIds: budgetSearchIds(book, charge.day) };
        },
    };
}
export type BalanceStore = ReturnType<typeof createBalanceStore>;
