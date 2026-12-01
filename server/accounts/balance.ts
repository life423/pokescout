import path from "node:path";
import { DATA_DIR } from "../lib/paths.ts";
import { jsonStore } from "../lib/json-store.ts";

// What each account may search, kept apart from provider spending, which
// records real provider dollars. Free searches reset at midnight Central.
const ZONE = "America/Chicago";
const REPEAT_WINDOW_MS = 12 * 60 * 60_000;
const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
export const centralDay = (at: number) => dayFormat.format(at);
/** The first instant of the next Central day. */
export function nextCentralMidnight(at: number): number {
    const today = centralDay(at);
    let t = Math.floor(at / 3_600_000) * 3_600_000 + 3_600_000;
    while (centralDay(t) === today) t += 3_600_000;
    return t;
}

export type SearchKind = "free" | "paid" | "repeat";
interface AccountBalance { freeDay: string | null; paid: number; recent: Record<string, number> }
interface Charge { accountId: string; kind: SearchKind; day: string; criteria: string; at: number; refunded: boolean }
interface Book { version: 1; accounts: Record<string, AccountBalance>; searches: Record<string, Charge> }
const validBook = (value: unknown): value is Book => !!value && typeof value === "object" && (value as Book).version === 1 &&
    !!(value as Book).accounts && !!(value as Book).searches;

export class NoSearchesLeftError extends Error {
    constructor(readonly nextFreeAt: number) { super("You've used today's free search."); }
}

export function createBalanceStore(file = path.join(DATA_DIR, "accounts", "balance.json"), now = () => Date.now()) {
    const store = jsonStore<Book>(file, () => ({ version: 1, accounts: {}, searches: {} }), validBook);
    const account = (book: Book, id: string) => book.accounts[id] ??= { freeDay: null, paid: 0, recent: {} };
    return {
        async status(accountId: string) {
            const book = await store.read(), at = now(), balance = book.accounts[accountId];
            return { freeToday: balance?.freeDay !== centralDay(at), paid: balance?.paid ?? 0, nextFreeAt: new Date(nextCentralMidnight(at)).toISOString() };
        },
        /** Charges a search before it runs. A repeat of the same search within 12 hours is free. */
        charge: (accountId: string, searchId: string, criteria: string, freeAllowed = true) => store.change(book => {
            const at = now(), today = centralDay(at), balance = account(book, accountId);
            for (const [key, when] of Object.entries(balance.recent)) if (at - when >= REPEAT_WINDOW_MS) delete balance.recent[key];
            let kind: SearchKind;
            if (balance.recent[criteria] !== undefined) kind = "repeat";
            else if (balance.freeDay !== today && freeAllowed) { balance.freeDay = today; kind = "free"; }
            else if (balance.paid > 0) { balance.paid--; kind = "paid"; }
            else throw new NoSearchesLeftError(nextCentralMidnight(at));
            if (kind !== "repeat") balance.recent[criteria] = at;
            for (const [id, old] of Object.entries(book.searches)) if (at - old.at > 30 * 24 * 60 * 60_000) delete book.searches[id];
            book.searches[searchId] = { accountId, kind, day: today, criteria, at, refunded: false };
            return kind;
        }),
        /** Gives a failed or empty search back. Safe to call more than once. */
        refund: (searchId: string) => store.change(book => {
            const charge = book.searches[searchId];
            if (!charge || charge.refunded) return false;
            charge.refunded = true;
            const balance = account(book, charge.accountId);
            if (charge.kind === "free" && balance.freeDay === charge.day) balance.freeDay = null;
            if (charge.kind === "paid") balance.paid++;
            if (charge.kind !== "repeat" && balance.recent[charge.criteria] === charge.at) delete balance.recent[charge.criteria];
            return true;
        }),
        owner: async (searchId: string) => (await store.read()).searches[searchId]?.accountId ?? null,
        /** Today's free searches, for the daily free-search spending limit. */
        freeSearchesToday: async () => {
            const today = centralDay(now());
            return Object.entries((await store.read()).searches).filter(([, c]) => c.kind === "free" && c.day === today && !c.refunded).map(([id]) => id);
        },
    };
}
export type BalanceStore = ReturnType<typeof createBalanceStore>;
