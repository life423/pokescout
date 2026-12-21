// Frozen per-card evidence for the answer key, written by build-snapshots.ts.
// A snapshot holds only what local runs already saved. Nothing here is fetched.
import fs from "node:fs/promises";
import path from "node:path";
import type { CardSearchRequest } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import { SNAPSHOT_DIR, type AnswerKeyCard } from "./config.ts";

export interface SnapshotAssessment {
    searchId: string;
    savedAt: string;
    checkedAt: string | null;
    /** Models the local AI log recorded for listing reviews while this run's reviews were saved. */
    models: string[];
    summary: {
        mode: string | null; reviewStage: string | null; identityTriage: string | null; identityStatus: string | null;
        verdict: string | null; printingStatus: string | null; condition: string | null; grade: number | null; cgcGrade: number | null;
        confidence: string | null; coverage: { front: boolean; back: boolean; surface: boolean } | null; findings: number;
    };
    criteria: CardSearchRequest;
    review: ListingReview;
}

export interface SnapshotPhoto { url: string; sha256: string | null; localPath: string | null }

export interface SnapshotListing {
    id: string;
    itemNumber: string;
    url: string;
    title: string;
    price: number | null;
    shipping: number | null;
    /** Item plus quoted shipping to the search destination, before tax. Null when shipping was unquoted. */
    delivered: number | null;
    quotedAt: string | null;
    condition: string | null;
    cardCondition: string | null;
    seller: { feedbackPercentage: number | null; feedbackScore: number | null; id: string | null };
    photos: SnapshotPhoto[];
    /** Run-specific frozen eBay details (destination tokenized, seller name replaced by a hash). */
    details: Record<string, ListingDetails>;
    seenIn: string[];
    assessments: SnapshotAssessment[];
}

export interface SnapshotRun {
    searchId: string;
    kind: "assessed" | "inventory-only";
    savedAt: string;
    build: string | null;
    criteria: CardSearchRequest;
    counts: { inventory: number; identityCandidates: number; identityAdmitted: number; conditionAdmitted: number; reviewsSaved: number; fullAssessments: number };
    identityCandidateIds: string[];
    identityAdmittedIds: string[];
    conditionAdmittedIds: string[];
    recordedOutcome: null | { status: string; note: string; recommendations: { listingId: string; total: number }[];
        evaluatedListingIds: string[]; excludedListingIds: string[]; verifiedReviews: ListingReview[]; checkedAt: string | null };
    /** Saved offer-comparison answers whose picks all belong to this run's reviewed copies, oldest first.
     * key and data are the saved cache entry, reused only when today's request matches it byte for byte. */
    comparisonAnswers: { key: string; savedAt: string; data: unknown; picks: { listingId: string; reasonCode: string; findingIndex: number | null; comparisonListingId: string | null }[] }[];
    models: string[];
}

export interface CardSnapshot {
    version: 1;
    builtAt: string;
    card: AnswerKeyCard;
    query: string;
    resolvedPrinting: CardSearchRequest;
    runs: SnapshotRun[];
    listings: Record<string, SnapshotListing>;
    gaps: string[];
}

export const snapshotFile = (card: Pick<AnswerKeyCard, "slug">) => path.join(SNAPSHOT_DIR, `${card.slug}.json`);

export async function readSnapshot(card: Pick<AnswerKeyCard, "slug">): Promise<CardSnapshot | null> {
    try { return JSON.parse(await fs.readFile(snapshotFile(card), "utf8")) as CardSnapshot; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

export const itemNumber = (listingId: string) => listingId.split("|")[1] ?? listingId;
export const listingIdFor = (item: string) => /^v1\|/.test(item) ? item : `v1|${item}|0`;
