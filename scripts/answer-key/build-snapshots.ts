// Freezes every locally saved search of the 50 audit cards into one snapshot per card.
// Reads only saved local evidence: search plans and inventories, held search results,
// cached getItem reads, saved listing reviews, offer-comparison answers, development
// recordings and the AI usage log. It makes no eBay, OpenAI or other network request.
//
//   npm run answerkey:snapshots -- [--source <data folder>]
//
// The source defaults to POKEMON_FLIPPER_DATA_DIR (the local server's data folder).
// Seller names are replaced by a one-way hash and buyer ZIPs by a fixed token.
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import type { CardSearchResponse } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import { normalizedPhoto } from "../../shared/listing-evidence.ts";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import { DATA_DIR } from "../../server/lib/paths.ts";
import { AUDIT_CARDS, HOLDOUT_CARDS, HOLDOUT_FILE, SNAPSHOT_DIR, DESTINATION_TOKEN, argument, auditCriteria, sameCard, searchedBefore } from "./config.ts";
import { itemNumber, snapshotFile, type CardSnapshot, type SnapshotAssessment, type SnapshotListing, type SnapshotRun } from "./snapshot.ts";

const source = path.resolve(argument("source") ?? DATA_DIR);
const cacheDir = path.join(source, "price-cache");
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const cacheFile = (key: string) => path.join(cacheDir, `${createHash("sha1").update(key).digest("hex")}.json`);
type Entry<T = any> = { key: string; savedAt: string; data: T };

async function readEntry<T = any>(key: string): Promise<Entry<T> | null> {
    try {
        const entry = JSON.parse(await fs.readFile(cacheFile(key), "utf8")) as Entry<T>;
        return entry && entry.key === key ? entry : null;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
    }
}

/** Seller names become a stable hash; buyer destinations become a token. Nothing else changes. */
function sanitize<T>(value: T): T {
    return JSON.parse(JSON.stringify(value), (key, field) => {
        if (key === "shippingDestination" && typeof field === "string") return DESTINATION_TOKEN;
        if (key === "seller" && field && typeof field === "object" && !Array.isArray(field) && "username" in field) {
            const { username, ...rest } = field as { username?: string | null };
            return { ...rest, id: username ? sha256(`seller:${username}`).slice(0, 16) : null };
        }
        return field;
    });
}

// One pass over the cache finds every saved search plan and offer-comparison answer.
async function scanCache() {
    const plans: Entry[] = [], answers: Entry[] = [];
    for (const name of await fs.readdir(cacheDir)) {
        if (!name.endsWith(".json")) continue;
        const handle = await fs.open(path.join(cacheDir, name), "r");
        let head: string;
        try { const buffer = Buffer.alloc(160); const { bytesRead } = await handle.read(buffer, 0, 160, 0); head = buffer.toString("utf8", 0, bytesRead); }
        finally { await handle.close(); }
        const plan = /^\{\s*"key"\s*:\s*"private-search-work:v1:[0-9a-f]{64}"/.test(head);
        const answer = /^\{\s*"key"\s*:\s*"private-card-deal-selection:v1:/.test(head);
        if (!plan && !answer) continue;
        const entry = JSON.parse(await fs.readFile(path.join(cacheDir, name), "utf8")) as Entry;
        (plan ? plans : answers).push(entry);
    }
    return { plans, answers };
}

async function readRecordings() {
    const directory = path.join(source, "dev-replays"), recordings = new Map<string, any>();
    let names: string[] = [];
    try { names = await fs.readdir(directory); } catch { return recordings; }
    for (const name of names.filter(name => name.endsWith(".json.gz"))) {
        try {
            const recording = JSON.parse(gunzipSync(await fs.readFile(path.join(directory, name))).toString("utf8"));
            if (recording?.searchId) recordings.set(recording.searchId, recording);
        } catch { console.warn(`Skipped an unreadable recording: ${name}`); }
    }
    return recordings;
}

async function readModelLog() {
    const directory = path.join(source, "ai-usage"), rows: { at: number; model: string }[] = [];
    let names: string[] = [];
    try { names = await fs.readdir(directory); } catch { return rows; }
    for (const name of names.filter(name => name.endsWith(".ndjson"))) {
        for (const line of (await fs.readFile(path.join(directory, name), "utf8")).split("\n")) {
            if (!line.includes('"model"') || !/Review listing|listing photo|condition|identity|Verify/i.test(line)) continue;
            try { const row = JSON.parse(line); if (row.model && row.at) rows.push({ at: Date.parse(row.at), model: row.model }); } catch { /* partial line */ }
        }
    }
    return rows.sort((a, b) => a.at - b.at);
}

const fullAssessment = (review: ListingReview) => review.mode === "deep" && review.reviewStage === "condition" && !!review.conditionAssessment;

function summarize(review: ListingReview): SnapshotAssessment["summary"] {
    const a = review.conditionAssessment;
    return { mode: review.mode ?? null, reviewStage: review.reviewStage ?? null, identityTriage: review.identityTriage ?? null,
        identityStatus: review.identityStatus ?? null, verdict: review.verdict ?? null, printingStatus: review.printingStatus ?? null,
        condition: a?.condition ?? null, grade: a?.grade ?? null, cgcGrade: a?.cgcGrade ?? null, confidence: a?.confidence ?? null,
        coverage: a?.coverage ?? null, findings: a?.findings.length ?? 0 };
}

const { plans, answers } = await scanCache();
const recordings = await readRecordings();
const modelLog = await readModelLog();
const modelsBetween = (from: number, to: number) => [...new Set(modelLog.filter(row => row.at >= from - 60_000 && row.at <= to + 60_000).map(row => row.model))];
console.log(`Scanned ${plans.length} saved search plans, ${answers.length} offer-comparison answers and ${recordings.size} recordings in ${source}.`);
await fs.mkdir(SNAPSHOT_DIR, { recursive: true });

const totals = { cards: 0, assessedCards: 0, runs: 0, listings: 0, assessments: 0 };
for (const card of AUDIT_CARDS) {
    const matching = plans.filter(entry => entry.data?.criteria?.grader === "raw" && sameCard(entry.data.criteria, card))
        .sort((a, b) => a.savedAt.localeCompare(b.savedAt));
    const listings: Record<string, SnapshotListing> = {};
    const runs: SnapshotRun[] = [];
    const gaps: string[] = [];
    const listing = (id: string): SnapshotListing => listings[id] ??= { id, itemNumber: itemNumber(id), url: `https://www.ebay.com/itm/${itemNumber(id)}`,
        title: "", price: null, shipping: null, delivered: null, quotedAt: null, condition: null, cardCondition: null,
        seller: { feedbackPercentage: null, feedbackScore: null, id: null }, photos: [], details: {}, seenIn: [], assessments: [] };
    const remember = (row: SnapshotListing, details: Partial<ListingDetails> & { total?: number | null }, at: string | null) => {
        // The newest quote describes the listing; each run keeps its own frozen details.
        if (row.quotedAt && at && row.quotedAt > at) return;
        const clean = sanitize(details);
        row.title = clean.title ?? row.title;
        row.price = clean.price ?? null;
        row.shipping = clean.shipping ?? null;
        row.delivered = typeof row.price === "number" && typeof row.shipping === "number" ? Math.round((row.price + row.shipping) * 100) / 100 : null;
        row.quotedAt = at;
        row.condition = clean.condition ?? row.condition;
        row.cardCondition = clean.cardCondition ?? row.cardCondition;
        const seller = clean.seller as { feedbackPercentage?: number; feedbackScore?: number; id?: string | null } | null | undefined;
        if (seller) row.seller = { feedbackPercentage: seller.feedbackPercentage ?? null, feedbackScore: seller.feedbackScore ?? null, id: seller.id ?? null };
        const single = (clean as { image?: string | null }).image;
        const images = clean.images ?? (single ? [single] : []);
        for (const url of images) if (!row.photos.some(photo => normalizedPhoto(photo.url) === normalizedPhoto(url))) row.photos.push({ url, sha256: null, localPath: null });
    };

    for (const plan of matching) {
        const searchId: string = plan.data.searchId;
        const planKey = `private-search-work:v1:${sha256(searchId)}`;
        const [inventory, summary] = await Promise.all([
            readEntry<CardSearchResponse>(`${planKey}:inventory`), readEntry<Record<string, { details: ListingDetails; at: number }>>(`raw-search-summaries:v1:${searchId}`),
        ]);
        const candidateIds: string[] = plan.data.identityCandidateIds ?? [];
        const inventoryRows = inventory ? [...inventory.data.verified, ...inventory.data.candidates] : [];
        const destination = inventory?.data.shippingDestination ?? Object.values(summary?.data ?? {})[0]?.details.shippingDestination ?? null;
        for (const row of inventoryRows) {
            const target = listing(row.id);
            if (!target.seenIn.includes(searchId)) target.seenIn.push(searchId);
            remember(target, row, row.detailsCheckedAt ?? row.checkedAt ?? inventory!.savedAt);
        }
        for (const [id, held] of Object.entries(summary?.data ?? {})) {
            const target = listing(id);
            if (!target.seenIn.includes(searchId)) target.seenIn.push(searchId);
            target.details[searchId] = sanitize(held.details);
            remember(target, held.details, held.details.retrievedAt ?? new Date(held.at).toISOString());
        }
        let reviewsSaved = 0, fullAssessments = 0, first = Infinity, last = 0;
        const runAssessments: { id: string; assessment: SnapshotAssessment }[] = [];
        for (const id of candidateIds) {
            const saved = await readEntry<{ criteria: any; review: ListingReview; photoEvidence?: { photos: { url: string; hash: string }[] } }>(
                `private-listing-review:v1:${sha256(JSON.stringify([searchId, id]))}`);
            if (!saved?.data?.review) continue;
            reviewsSaved++;
            const at = Date.parse(saved.savedAt);
            first = Math.min(first, at); last = Math.max(last, at);
            const review = sanitize(saved.data.review);
            if (fullAssessment(review)) fullAssessments++;
            const target = listing(id);
            for (const photo of saved.data.photoEvidence?.photos ?? []) {
                const known = target.photos.find(row => normalizedPhoto(row.url) === normalizedPhoto(photo.url));
                if (known) known.sha256 ??= photo.hash; else target.photos.push({ url: photo.url, sha256: photo.hash, localPath: null });
            }
            runAssessments.push({ id, assessment: { searchId, savedAt: saved.savedAt, checkedAt: review.checkedAt ?? null, models: [],
                summary: summarize(review), criteria: sanitize(saved.data.criteria), review } });
        }
        const models = Number.isFinite(first) ? modelsBetween(first, last) : [];
        for (const { id, assessment } of runAssessments) listings[id]!.assessments.push({ ...assessment, models });
        // getItem reads carry the seller's condition notes the final check uses.
        if (destination) for (const id of new Set(runAssessments.map(row => row.id))) {
            const item = await readEntry<ListingDetails>(`ebay:item:${id}:ship-to:${destination}`);
            if (item?.data && !item.data.fromSearchSummary) listings[id]!.details[`getItem:${searchId}`] = sanitize(item.data);
        }
        const recording = recordings.get(searchId);
        const outcome = recording?.segments?.flatMap((segment: any) => segment.events).filter((row: any) => row.event?.type === "outcome").at(-1)?.event.outcome;
        const evaluation = outcome?.evaluation;
        runs.push({
            searchId, kind: fullAssessments ? "assessed" : "inventory-only", savedAt: plan.savedAt, build: outcome?.build ?? null,
            criteria: sanitize(plan.data.criteria),
            counts: { inventory: inventoryRows.length || Object.keys(summary?.data ?? {}).length, identityCandidates: candidateIds.length,
                identityAdmitted: plan.data.identityAdmittedIds?.length ?? 0, conditionAdmitted: plan.data.conditionAdmittedIds?.length ?? 0, reviewsSaved, fullAssessments },
            identityCandidateIds: candidateIds, identityAdmittedIds: plan.data.identityAdmittedIds ?? [], conditionAdmittedIds: plan.data.conditionAdmittedIds ?? [],
            recordedOutcome: outcome ? { status: outcome.status, note: outcome.note ?? "",
                recommendations: (evaluation?.recommendations ?? []).map((pick: any) => ({ listingId: pick.listingId, total: pick.total })),
                evaluatedListingIds: evaluation?.evaluatedListingIds ?? [], excludedListingIds: evaluation?.excludedListingIds ?? [],
                verifiedReviews: sanitize(evaluation?.verifiedReviews ?? []), checkedAt: evaluation?.checkedAt ?? null } : null,
            comparisonAnswers: [], models,
        });
        if (!summary) gaps.push(`${searchId}: no held search results were saved, so frozen eBay details are missing for this run.`);
        if (fullAssessments && !outcome) gaps.push(`${searchId}: no development recording, so this run's final picks are known only from saved comparison answers.`);
    }
    // Assign each saved comparison answer to the latest run that had already assessed all its picks.
    for (const answer of answers) {
        const picks = answer.data?.output?.picks;
        if (!Array.isArray(picks) || !picks.length) continue;
        const ids: string[] = picks.map((pick: any) => pick.listingId);
        const owner = runs.filter(run => run.kind === "assessed" && run.savedAt <= new Date(Date.parse(answer.savedAt) + 30 * 60_000).toISOString() &&
            ids.every(id => listings[id]?.assessments.some(row => row.searchId === run.searchId && Date.parse(row.savedAt) <= Date.parse(answer.savedAt) + 1000)))
            .sort((a, b) => Math.max(...ids.map(id => Date.parse(listings[id]!.assessments.find(row => row.searchId === b.searchId)!.savedAt))) -
                Math.max(...ids.map(id => Date.parse(listings[id]!.assessments.find(row => row.searchId === a.searchId)!.savedAt))))[0];
        owner?.comparisonAnswers.push({ key: answer.key, savedAt: answer.savedAt, data: answer.data, picks });
    }
    for (const run of runs) run.comparisonAnswers.sort((a, b) => a.savedAt.localeCompare(b.savedAt));
    if (!runs.length) gaps.push("No local search of this card was saved. Hosted (Pixel) runs live in the hosted database and are not in this snapshot.");
    else if (!runs.some(run => run.kind === "assessed")) gaps.push("Local data holds discovery inventories only (the independent eBay ledger). The audited app runs were hosted (Pixel), so no saved photo assessment is available offline.");
    else gaps.push("Hosted (Pixel) runs and their assessments are not in local data; only local (Chrome) runs are frozen here.");
    const snapshot: CardSnapshot = { version: 1, builtAt: new Date().toISOString(), card, query: `${card.name} ${card.number} ${card.set} Unlimited holo, ungraded`,
        resolvedPrinting: auditCriteria(card) as any, runs, listings, gaps };
    await fs.writeFile(snapshotFile(card), JSON.stringify(snapshot));
    const assessments = Object.values(listings).reduce((sum, row) => sum + row.assessments.length, 0);
    totals.cards++; totals.runs += runs.length; totals.listings += Object.keys(listings).length; totals.assessments += assessments;
    if (runs.some(run => run.kind === "assessed")) totals.assessedCards++;
    console.log(`${card.slug}: ${runs.length} run(s), ${Object.keys(listings).length} listings, ${assessments} saved assessments`);
}

// The holdout gets a card list and query only: no snapshot, no labels.
const searched = HOLDOUT_CARDS.filter(target => plans.some(entry => searchedBefore(entry.data?.criteria, target)));
if (searched.length) console.warn(`Holdout cards already searched locally: ${searched.map(row => row.name).join(", ")}. Replace them before the final check.`);
await fs.writeFile(HOLDOUT_FILE, JSON.stringify({ version: 1, purpose: "do not use for tuning; final fresh-search 10/10 check only",
    rule: "No snapshot, label or replay of these cards may exist before the final check. Search each once, fresh, after the pipeline is frozen.",
    checkedAt: new Date().toISOString(), previouslySearchedLocally: searched.map(row => `${row.name} ${row.number}`),
    cards: HOLDOUT_CARDS.map(target => ({ ...target, query: `${target.name} ${target.number} ${target.set} Unlimited holo, ungraded`, criteria: auditCriteria(target) })) }, null, 2) + "\n");
console.log(`Done: ${totals.cards} cards (${totals.assessedCards} with saved assessments), ${totals.runs} runs, ${totals.listings} listings, ${totals.assessments} assessments.`);
