import fs from "node:fs/promises";
import path from "node:path";
import { gzip, gunzip } from "node:zlib";
import { promisify } from "node:util";
import type { CardSearchRequest, CardSearchResponse } from "../../shared/card-search.ts";
import type { SearchRunEvent } from "../../shared/search-pipeline.ts";
import { activeEnds, knownEnd, listingFreshness } from "../ebay/listing-expiry.ts";
import { DATA_DIR } from "../lib/paths.ts";
import { writeJsonAtomic } from "../lib/atomic-json.ts";
import { parseCardSearch } from "./card-search.ts";
import type { prepareCardSearch } from "./plan.ts";

// Development recordings of finished searches, for replay without eBay.
// A recording keeps what the server retrieved and every event it streamed.
// Seller usernames are removed before anything is written, and recordings
// expire together at the earliest listing deadline.

const pack = promisify(gzip), unpack = promisify(gunzip);
function usable(recording: SearchRecording, now: number) {
    const at = Date.parse(recording.recordedAt);
    if (!(at <= now && now < at + listingFreshness)) return false;
    // Retrieval batches, review snapshots and recommendation events duplicate
    // the same offer. Never replay only part of a stale decision.
    return now < knownEnd(recording) && !activeEnds.blocked(recording, now);
}

export type RecordedJob = { kind: "new" } | { kind: "continue"; selected?: string };
export interface RecordedSegment { job: RecordedJob; events: { t: number; event: SearchRunEvent }[] }
export interface SearchRecording {
    version: 1;
    searchId: string;
    recordedAt: string;
    criteria: CardSearchRequest;
    key: string;
    retrieval: { batches: CardSearchResponse[]; result: CardSearchResponse };
    segments: RecordedSegment[];
    /** Rebuilt from saved listings rather than recorded live: it has listings but no events. */
    imported?: boolean;
}
export interface RecordingSummary { file: string; key: string; recordedAt: string; label: string; listings: number; status: string; imported?: boolean }

/** The search a recording answers: the same validated criteria, whatever order the fields came in. */
export function recordingKey(criteria: unknown): string | null {
    try { return JSON.stringify(parseCardSearch(criteria)); } catch { return null; }
}

/** A short human label for a recorded search, like "Raichu 14/64 · PSA 9". */
export function recordingLabel(criteria: Partial<CardSearchRequest>): string {
    const card = [criteria.name, criteria.number, criteria.set, criteria.year].filter(Boolean).join(" ");
    const slab = criteria.grader && criteria.grader !== "raw" ? ` · ${criteria.grader} ${criteria.grade ?? ""}`.trimEnd() : "";
    return (card || "Search") + slab;
}

/** Removes seller usernames everywhere; feedback figures stay for the 95% floor. */
export function withoutSellerNames<T>(value: T): T {
    return JSON.parse(JSON.stringify(value), (key, field) =>
        key === "seller" && field && typeof field === "object" && !Array.isArray(field) && "username" in field ? { ...field, username: null } : field);
}

/** The recording as it would be for a new search: every mention of the old search ID now names the new one. */
export function forSearch<T>(value: T, from: string, to: string): T {
    return JSON.parse(JSON.stringify(value).replaceAll(from, to));
}

export function createSearchRecordings(directory = path.join(DATA_DIR, "dev-replays"), now = () => Date.now()) {
    const files = new Map<string, string>();
    const metaFile = (file: string) => file.replace(/\.json\.gz$/, ".meta.json");

    async function discard(file: string) {
        if (path.basename(file) !== file || !file.endsWith(".json.gz")) throw new Error("Invalid recording path.");
        await fs.rm(path.join(directory, file), { force: true });
        await fs.rm(path.join(directory, metaFile(file)), { force: true });
    }
    async function load(file: string): Promise<SearchRecording | null> {
        const recording = JSON.parse(String(await unpack(await fs.readFile(path.join(directory, file))))) as SearchRecording;
        if (recording?.version !== 1 || !Array.isArray(recording.segments) || !recording.retrieval?.result) throw new Error("This replay recording is not readable.");
        if (!usable(recording, now())) { await discard(file); return null; }
        return recording;
    }
    async function write(file: string, recording: SearchRecording) {
        await fs.mkdir(directory, { recursive: true });
        if (!usable(recording, now())) return discard(file);
        const clean = withoutSellerNames(recording);
        const target = path.join(directory, file), temporary = `${target}.${process.pid}.tmp`;
        await fs.writeFile(temporary, await pack(JSON.stringify(clean)));
        await fs.rename(temporary, target);
        const last = clean.segments.at(-1)?.events.at(-1)?.event;
        const summary: RecordingSummary = { file, key: clean.key, recordedAt: clean.recordedAt, label: recordingLabel(clean.criteria),
            listings: clean.retrieval.result.identityCandidateIds?.length ?? 0,
            status: last?.type === "outcome" ? last.outcome.status : last?.type ?? (clean.imported ? "imported" : "unknown"), ...(clean.imported && { imported: true }) };
        await writeJsonAtomic(path.join(directory, metaFile(file)), summary);
    }

    async function list(): Promise<RecordingSummary[]> {
        let names: string[];
        try { names = await fs.readdir(directory); } catch { return []; }
        const summaries: RecordingSummary[] = [];
        for (const name of names.filter(item => item.endsWith(".meta.json"))) {
            try {
                const summary = JSON.parse(await fs.readFile(path.join(directory, name), "utf8")) as RecordingSummary;
                if (metaFile(summary.file) === name && await load(summary.file)) summaries.push(summary);
            } catch { /* a half-written recording is skipped */ }
        }
        return summaries.sort((a, b) => b.recordedAt.localeCompare(a.recordedAt));
    }

    return {
        list,
        /** Saves a finished new search. */
        async save(searchId: string, criteria: CardSearchRequest, retrieval: SearchRecording["retrieval"], segment: RecordedSegment, { imported = false, recordedAt: at }: { imported?: boolean; recordedAt?: string } = {}) {
            const key = recordingKey(criteria);
            if (!key) return;
            const recordedAt = at ?? new Date(now()).toISOString();
            const slug = recordingLabel(criteria).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "search";
            const file = `${recordedAt.replace(/[:.]/g, "-")}-${slug}-${searchId.slice(0, 8)}.json.gz`;
            await write(file, { version: 1, searchId, recordedAt, criteria, key, retrieval, segments: [segment], ...(imported && { imported }) });
            files.set(searchId, file);
        },
        /** Adds a continuation (a picked printing, or a retry) to the search's recording. */
        async append(searchId: string, segment: RecordedSegment) {
            const file = files.get(searchId);
            if (!file) return;
            const recording = await load(file);
            if (!recording) return;
            recording.segments.push(segment);
            await write(file, recording);
        },
        /** The newest recording of these criteria, ready for the new search ID. */
        async find(criteria: unknown, searchId: string): Promise<SearchRecording | null> {
            const key = recordingKey(criteria);
            const match = key ? (await list()).find(item => item.key === key) : undefined;
            if (!match) return null;
            const recording = await load(match.file);
            return recording && forSearch(recording, recording.searchId, searchId);
        },
    };
}
export type SearchRecordings = ReturnType<typeof createSearchRecordings>;
export const searchRecordings = createSearchRecordings();

const words = (text: string) => text.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}/]+/gu, " ").trim().split(/\s+/).filter(Boolean);

/** Development replay: a typed search that names a recorded one plans exactly that search, with no AI
 * interpretation, so its criteria match the recording. Anything else is planned as usual. */
export function replayPlanner(prepare: typeof prepareCardSearch, recordings: SearchRecordings = searchRecordings): typeof prepareCardSearch {
    return async (input, signal, photoDeadline) => {
        const text = typeof (input as { input?: unknown } | null)?.input === "string" ? (input as { input: string }).input : "";
        const typed = words(text);
        if (typed.length) for (const item of await recordings.list()) {
            const criteria = parseCardSearch(JSON.parse(item.key));
            const known = new Set(words([item.label, criteria.year || ""].join(" ")));
            if (!typed.every(word => known.has(word))) continue;
            return { input: text.trim(), criteria, year: criteria.year || null, source: "local", requiresReview: false, catalogStatus: "skipped", choices: [],
                notes: [`Replay: this plays the recorded search “${item.label}”.`] };
        }
        return prepare(input, signal, photoDeadline);
    };
}
