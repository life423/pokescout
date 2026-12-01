import type { Response } from "express";
import { parseCardSearch } from "../search/card-search.ts";
import { aiSpending } from "../ai/spending.ts";
import { createBalanceStore, NoSearchesLeftError, type BalanceStore } from "./balance.ts";
import type { Account } from "./users.ts";

/** How the search routes charge, refund and check ownership. Without sign-in, everything is allowed. */
export interface SearchAccess {
    /** null to go ahead, or the refusal to send. */
    begin(res: Response, searchId: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> } | null>;
    refund(searchId: string): Promise<void>;
    allowed(res: Response, searchId: unknown): Promise<boolean>;
}

export function createSearchAccess({ required = () => process.env.POKESCOUT_REQUIRE_SIGN_IN === "1", balance = createBalanceStore(),
    freeDailyUsd = () => Number(process.env.POKESCOUT_FREE_DAILY_USD ?? 25), spentUsd = async (searchId: string) => (await aiSpending.summary(searchId)).committedUsd }: {
    required?: () => boolean; balance?: BalanceStore; freeDailyUsd?: () => number; spentUsd?: (searchId: string) => Promise<number>;
} = {}): SearchAccess {
    const accountOf = (res: Response) => res.locals.account as Account | undefined;
    return {
        async begin(res, searchId, body) {
            if (!required()) return null;
            const account = accountOf(res);
            if (!account) return { status: 401, body: { error: "Sign in to continue.", code: "SIGN_IN_REQUIRED" } };
            let criteria: string;
            // An invalid request is refused by the search itself, without a charge.
            try { criteria = JSON.stringify(parseCardSearch(body)); } catch { return null; }
            // Safety net: once today's free searches have spent the daily limit, free searches rest until midnight.
            const today = await balance.freeSearchesToday();
            const spent = (await Promise.all(today.map(id => spentUsd(id).catch(() => 0)))).reduce((sum, usd) => sum + usd, 0);
            try { await balance.charge(account.id, searchId, criteria, spent < freeDailyUsd()); return null; }
            catch (error) {
                if (!(error instanceof NoSearchesLeftError)) throw error;
                return { status: 402, body: { error: "You've used today's free search. Your next free search is ready at midnight Central.",
                    code: "NO_SEARCHES_LEFT", nextFreeAt: new Date(error.nextFreeAt).toISOString() } };
            }
        },
        async refund(searchId) { if (required()) await balance.refund(searchId); },
        async allowed(res, searchId) {
            if (!required()) return true;
            const account = accountOf(res);
            return !!account && typeof searchId === "string" && await balance.owner(searchId) === account.id;
        },
    };
}
