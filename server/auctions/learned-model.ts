import { trainingSnapshots } from "../db/predictions.ts";
import { fitLearned, type LearnedFit } from "../../shared/auctions/learned.ts";
import { closingShares } from "./closing-share.ts";
import { createDailyFit, fitStore, type DailyFitDeps } from "./daily-fit.ts";
import { settledRows, type AuctionSnapshot } from "./snapshots.ts";
import type { AuctionShares } from "../../shared/auctions/predict.ts";

// The learned model in use (shared/auctions/learned.ts): refit at most once a day from every settled snapshot
// (daily-fit.ts). A search only ever reads it; with no fit to keep, the plain method applies.

export const LEARNED_KEY = "auction-learned:v3";

export type LearnedDeps = Omit<DailyFitDeps<LearnedFit>, "make"> & {
    snapshots(): Promise<AuctionSnapshot[]>;
    /** What the plain method uses, so the model has to beat what the page would show without it. */
    shares?(): Promise<AuctionShares>;
};
const LIVE: LearnedDeps = { ...fitStore<LearnedFit>(LEARNED_KEY), snapshots: () => trainingSnapshots(), shares: () => closingShares.current() };

export function createLearnedModel({ snapshots, shares, ...deps }: LearnedDeps) {
    return createDailyFit<LearnedFit>({
        ...deps,
        async make() {
            const rows = await snapshots();
            return rows.length ? fitLearned(settledRows(rows, await shares?.())) : null;
        },
    }, () => fitLearned([]));
}
export const learnedModel = createLearnedModel(LIVE);
