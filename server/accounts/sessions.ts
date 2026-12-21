import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { DATA_DIR } from "../lib/paths.ts";
import { jsonStore } from "../lib/json-store.ts";
import { withFileLease } from "../lib/file-lease.ts";

// The browser holds a random token; only its hash is stored, so a copy of the
// file cannot sign anyone in. A session lasts 30 days from its last use: using the
// app renews it (at most once a day), so the owner stays signed in on each device.
const LIFETIME_MS = 30 * 24 * 60 * 60_000;
const RENEW_AFTER_MS = 24 * 60 * 60_000;
export const renewalDue = (expiresAt: number, at: number) =>
    expiresAt > at && expiresAt - at <= LIFETIME_MS - RENEW_AFTER_MS;
interface Session { version?: number; accountId: string; expiresAt: number }
// The Android app's sign-in nonces, hashed, each kept until its ID token expires, so a token signs in only once,
// across restarts and on any server sharing this file.
interface Book { version: 1; sessions: Record<string, Session>; nonces?: Record<string, number> }
const validBook = (value: unknown): value is Book => !!value && typeof value === "object" && (value as Book).version === 1 &&
    !!(value as Book).sessions && typeof (value as Book).sessions === "object";
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export function createSessionStore(file = path.join(DATA_DIR, "accounts", "sessions.json"), now = () => Date.now()) {
    const store = jsonStore<Book>(file, () => ({ version: 1, sessions: {} }), validBook);
    // The nonce and session book is shared by every app process. A per-instance
    // queue alone cannot prevent two processes accepting the same nonce or
    // overwriting one another's sessions.
    const change = <T>(edit: (book: Book) => T) => withFileLease(file, () => store.change(edit), {
        timeoutError: () => new Error("The sign-in session store is busy. Try again shortly."),
    });
    return {
        start: (accountId: string, version = 0) => change(book => {
            for (const [key, session] of Object.entries(book.sessions)) if (session.expiresAt <= now()) delete book.sessions[key];
            const token = randomBytes(32).toString("base64url");
            book.sessions[hash(token)] = { accountId, version, expiresAt: now() + LIFETIME_MS };
            return token;
        }),
        session: async (token: string) => {
            const session = (await store.read()).sessions[hash(token)];
            return session && session.expiresAt > now() ? session : null;
        },
        /** Pushes a live session's expiry out to a full lifetime once a day has passed; true when it did. */
        renew: (token: string) => change(book => {
            const session = book.sessions[hash(token)];
            const at = now();
            if (!session || !renewalDue(session.expiresAt, at)) return false;
            session.expiresAt = at + LIFETIME_MS;
            return true;
        }),
        endAllFor: (id: string) => change(book => {
            for (const [key, session] of Object.entries(book.sessions)) if (session.accountId === id) delete book.sessions[key];
        }),
        accountId: async (token: string) => {
            const session = (await store.read()).sessions[hash(token)];
            return session && session.expiresAt > now() ? session.accountId : null;
        },
        end: (token: string) => change(book => { delete book.sessions[hash(token)]; }),
        /** Records a nonce until expiresAt; false when it was already used. */
        claimNonce: (nonce: string, expiresAt: number) => change(book => {
            const nonces = book.nonces ??= {};
            for (const [key, until] of Object.entries(nonces)) if (until <= now()) delete nonces[key];
            if (nonces[hash(nonce)] !== undefined) return false;
            nonces[hash(nonce)] = expiresAt;
            return true;
        }),
    };
}
export type SessionStore = ReturnType<typeof createSessionStore>;
export const SESSION_LIFETIME_MS = LIFETIME_MS;
