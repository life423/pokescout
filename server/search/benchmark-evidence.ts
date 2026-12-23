// Opt-in local observer for the raw first-pick benchmark. Never feeds data back to a search.
// Facts are read inside guard(), so an unexpected value costs a record, never the search.
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { ListingDetails } from "../ebay/listings.ts";
import { isDevelopmentProcess } from "../lib/dev-replay.ts";
import { DATA_DIR, ROOT } from "../lib/paths.ts";
import type { DealEvaluation } from "../../shared/deals.ts";
import { excludedReview, type ReviewEntry, type SearchRunEvent } from "../../shared/search-pipeline.ts";
import type { ListingImage } from "./listing-images.ts";

const session = new AsyncLocalStorage<BenchmarkEvidence>();
const comparison = new AsyncLocalStorage<number>();
export const benchmarkEvidence = () => session.getStore();
const now = () => new Date().toISOString();
const MAX_PENDING_PHOTO_CHARS = 96 * 1024 * 1024;

function assessment(entry: ReviewEntry) {
    const r = entry.result;
    const state = excludedReview(r) ? "excluded" : r?.conditionAssessment?.grade != null ? "assessed"
        : entry.error || r?.conditionStatus === "failed" || r?.analysisOutcome === "invalid-response" || r?.analysisOutcome === "no-usable-photos" ? "failed"
        : r ? "identity-only" : "unchecked";
    return { state, checkedAt: r?.checkedAt ?? null, fingerprint: r?.sourceFingerprint ?? null,
        outcome: r?.analysisOutcome ?? null, band: r?.conditionAssessment?.condition ?? null,
        reason: entry.error ?? r?.summary ?? null, warnings: r?.warnings ?? [],
        conditionSummary: r?.conditionAssessment?.summary ?? null, grade: r?.conditionAssessment?.grade ?? null,
        findings: r?.conditionAssessment?.findings ?? [], terms: r?.refreshedTerms ? {
            price: r.refreshedTerms.price, shipping: r.refreshedTerms.shipping, total: r.refreshedTerms.total,
            checkedAt: r.refreshedTerms.checkedAt } : null };
}

export class BenchmarkEvidence {
    readonly segment = randomUUID();
    readonly startedAt = now();
    private readonly directory: string;
    private readonly ready: Promise<void>;
    private readonly pending = new Set<Promise<void>>();
    private readonly records: { sequence: number; kind: string; capturedAt: string; savedAt: string | null }[] = [];
    private readonly blobs = new Map<string, Promise<void>>();
    private readonly comparisons = new WeakMap<DealEvaluation, number>();
    private pendingPhotoChars = 0;
    private closed = false;
    private errors = 0;
    constructor(readonly searchId: string, readonly job: "new" | "continue", root: string) {
        // No caller-supplied listing/search ID or URL is ever used as a filesystem path.
        this.directory = path.join(root, this.segment);
        this.ready = fs.mkdir(path.join(this.directory, "photos"), { recursive: true }).then(() => {});
        void this.ready.catch(() => {}); // Errors are recorded by the individual writes and finish().
    }

    run<T>(work: () => T): T { return session.run(this, work); }

    private save(kind: string, materialize: () => string | Promise<string>) {
        if (this.closed) return 0;
        const record = { sequence: this.records.length + 1, kind, capturedAt: now(), savedAt: null as string | null };
        this.records.push(record);
        const write = this.ready.then(materialize).then(payload =>
            fs.writeFile(path.join(this.directory, record.sequence + ".json"), payload, { flag: "wx" }))
            .then(() => { record.savedAt = now(); }, () => { this.errors++; });
        this.pending.add(write);
        void write.then(() => this.pending.delete(write));
        return record.sequence;
    }

    private guard<T>(work: () => T): T | undefined {
        try { return work(); } catch { this.errors++; return undefined; }
    }

    /** The facts are read and copied before this returns; later changes to them are not recorded. */
    record(kind: string, facts: () => object): number {
        return this.guard(() => {
            const snapshot = JSON.stringify(facts());
            return this.save(kind, () => snapshot);
        }) ?? 0;
    }

    gallery(listingId: string, mode: string, fingerprint: string, images: ListingImage[]) {
        this.guard(() => this.saveGallery(listingId, mode, fingerprint, images));
    }

    private saveGallery(listingId: string, mode: string, fingerprint: string, images: ListingImage[]) {
        const size = images.reduce((n, i) => n + i.dataUrl.length, 0);
        if (this.pendingPhotoChars + size > MAX_PENDING_PHOTO_CHARS) {
            this.record("gallery", () => ({ listingId, mode, fingerprint, photos: [], missing: "archive-backlog" }));
            return;
        }
        const frozen = images.map(i => ({ url: i.url, dataUrl: i.dataUrl }));
        this.pendingPhotoChars += size;
        this.save("gallery", async () => {
            try {
                const photos = [];
                for (const image of frozen) {
                    const comma = image.dataUrl.indexOf(",");
                    const bytes = Buffer.from(image.dataUrl.slice(comma + 1), "base64");
                    const sha256 = createHash("sha256").update(bytes).digest("hex");
                    let write = this.blobs.get(sha256);
                    if (!write) {
                        write = fs.writeFile(path.join(this.directory, "photos", sha256), bytes, { flag: "wx" });
                        this.blobs.set(sha256, write);
                    }
                    await write;
                    photos.push({ url: image.url, sha256, bytes: bytes.length, mediaType: image.dataUrl.slice(5, comma).split(";")[0] });
                }
                return JSON.stringify({ listingId, mode, fingerprint, photos });
            } finally { this.pendingPhotoChars -= size; }
        });
    }

    async compare(work: () => Promise<DealEvaluation>) {
        const id = this.record("comparison", () => ({}));
        const result = await comparison.run(id, work);
        this.guard(() => this.comparisons.set(result, id));
        return result;
    }

    receipt(listingId: string, details: ListingDetails, source: "getItem" | "reused-getItem", stage: "finalist" | "quote-recovery") {
        // A recovered item keeps its provider clock. Neither a summary nor an undated receipt
        // can be converted into a fresh item response by the time it reached this observer.
        this.record(stage, () => ({ listingId, returnedId: details.id, comparison: comparison.getStore() ?? null,
            source: details.fromSearchSummary ? "search-summary" : source, retrievedAt: details.retrievedAt ?? null,
            price: details.price, shipping: details.shipping, availability: details.availability ?? null,
            destination: details.shippingDestination ?? null }));
    }

    failedFinalist(listingId: string, status: number | null) {
        this.record("finalist-error", () => ({ listingId, comparison: comparison.getStore() ?? null, status }));
    }

    event(event: SearchRunEvent) {
        if (event.type === "reviewed") this.record("review", () => ({ listingId: event.listingId, ...assessment(event.entry) }));
        if (event.type === "outcome") this.record("decision", () => {
            const { status, criteria, evaluation, reviews, note } = event.outcome;
            return { status, criteria: { ...criteria }, note, decidedAt: now(),
                comparison: evaluation && this.comparisons.get(evaluation) || null, checkedAt: evaluation?.checkedAt ?? null,
                destination: evaluation?.shippingDestination ?? null,
                picks: evaluation?.recommendations.map(p => ({ listingId: p.listingId, total: p.total, fingerprint: p.sourceFingerprint })) ?? [],
                evaluated: evaluation?.evaluatedListingIds.slice() ?? [], excluded: evaluation?.excludedListingIds.slice() ?? [],
                reviews: Object.fromEntries(Object.entries(reviews).map(([id, entry]) => [id, assessment(entry)])) };
        });
        if (event.type === "error" || event.type === "stopped") this.record("terminal", () => ({ status: event.type, decidedAt: now() }));
    }

    async finish() {
        this.closed = true;
        try {
            await Promise.all(this.pending);
            await this.ready;
            const manifest = { version: 1, segment: this.segment, searchId: this.searchId, job: this.job,
                startedAt: this.startedAt, archivedAt: now(), build: process.env.POKESCOUT_VERSION ?? null,
                errors: this.errors, records: this.records };
            // A partial or interrupted archive never looks like a published manifest.
            await fs.writeFile(path.join(this.directory, "manifest.tmp"), JSON.stringify(manifest), { flag: "wx" });
            await fs.rename(path.join(this.directory, "manifest.tmp"), path.join(this.directory, "manifest.json"));
            if (!this.errors) return;
        } catch { /* The app's search result survives local disk errors. */ }
        console.warn("Local benchmark evidence could not be saved completely.");
    }
}

export function localBenchmarkEvidence(searchId: string, job: "new" | "continue", replay: string) {
    if (process.env.POKESCOUT_BENCHMARK_EVIDENCE !== "1" || !isDevelopmentProcess() || replay !== "off") return;
    try {
        const localData = process.env.NODE_TEST_CONTEXT ? DATA_DIR : path.join(ROOT, "data");
        return new BenchmarkEvidence(searchId, job, path.join(localData, "benchmark-evidence"));
    } catch { console.warn("Local benchmark evidence could not be started."); }
}
