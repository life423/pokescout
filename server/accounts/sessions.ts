import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { DATA_DIR } from "../lib/paths.ts";
import { jsonStore } from "../lib/json-store.ts";

// The browser holds a random token; only its hash is stored, so a copy of the
// file cannot sign anyone in.
const LIFETIME_MS = 30 * 24 * 60 * 60_000;
interface Session { version?: number; accountId: string; expiresAt: number }
interface Book { version: 1; sessions: Record<string, Session> }
const validBook = (value: unknown): value is Book => !!value && typeof value === "object" && (value as Book).version === 1 &&
    !!(value as Book).sessions && typeof (value as Book).sessions === "object";
const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export function createSessionStore(file = path.join(DATA_DIR, "accounts", "sessions.json"), now = () => Date.now()) {
    const store = jsonStore<Book>(file, () => ({ version: 1, sessions: {} }), validBook);
    return {
        start: (accountId: string, version = 0) => store.change(book => {
            for (const [key, session] of Object.entries(book.sessions)) if (session.expiresAt <= now()) delete book.sessions[key];
            const token = randomBytes(32).toString("base64url");
            book.sessions[hash(token)] = { accountId, version, expiresAt: now() + LIFETIME_MS };
            return token;
        }),
        session: async (token: string) => {
            const session = (await store.read()).sessions[hash(token)];
            return session && session.expiresAt > now() ? session : null;
        },
        endAllFor: (id: string) => store.change(book => {
            for (const [key, session] of Object.entries(book.sessions)) if (session.accountId === id) delete book.sessions[key];
        }),
        accountId: async (token: string) => {
            const session = (await store.read()).sessions[hash(token)];
            return session && session.expiresAt > now() ? session.accountId : null;
        },
        end: (token: string) => store.change(book => { delete book.sessions[hash(token)]; }),
    };
}
export type SessionStore = ReturnType<typeof createSessionStore>;
export const SESSION_LIFETIME_MS = LIFETIME_MS;
