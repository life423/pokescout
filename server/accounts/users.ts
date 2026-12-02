import path from "node:path";
import { randomUUID } from "node:crypto";
import { DATA_DIR } from "../lib/paths.ts";
import { jsonStore } from "../lib/json-store.ts";
import type { GoogleIdentity } from "./google.ts";

// Accounts live in one small file for the closed test. The store's shape keeps
// a later move to a database a change inside this module only.
export interface Account { id: string; googleSubject: string; email: string; name: string | null; createdAt: string; lastSignInAt: string; status: "active" | "blocked" }
interface Book { version: 1; accounts: Record<string, Account> }
const validBook = (value: unknown): value is Book => !!value && typeof value === "object" && (value as Book).version === 1 &&
    !!(value as Book).accounts && typeof (value as Book).accounts === "object";

export function createAccountStore(file = path.join(DATA_DIR, "accounts", "accounts.json"), now = () => new Date()) {
    const store = jsonStore<Book>(file, () => ({ version: 1, accounts: {} }), validBook);
    return {
        /** The account for this Google identity, created on first sign-in. */
        signIn: (identity: GoogleIdentity) => store.change(book => {
            const at = now().toISOString();
            const existing = Object.values(book.accounts).find(account => account.googleSubject === identity.subject);
            if (existing) {
                if (existing.status === "blocked") return { ...existing };
                Object.assign(existing, { email: identity.email, name: identity.name, lastSignInAt: at });
                return { ...existing };
            }
            const account: Account = { id: randomUUID(), googleSubject: identity.subject, email: identity.email, name: identity.name,
                createdAt: at, lastSignInAt: at, status: "active" };
            book.accounts[account.id] = account;
            return { ...account };
        }),
        find: async (id: string) => { const account = (await store.read()).accounts[id]; return account ? { ...account } : null; },
    };
}
export type AccountStore = ReturnType<typeof createAccountStore>;
