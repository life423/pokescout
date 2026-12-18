import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { DATA_DIR } from "../lib/paths.ts";
import { writeJsonAtomic } from "../lib/atomic-json.ts";
import { readDataFile } from "../storage/data-file.ts";
import { StorageUnavailableError } from "../storage/config.ts";
import { GRADE_RUBRICS } from "./grade-rubrics.ts";

// The shared grade store: each listing's photos are graded once per grader
// version, and every later search, for any account, reuses that grade while
// the photos, public text and grading rubric stay the same.
//
// Only public listing evidence (photos, title, item specifics) goes into a
// grade. A user's criteria, destination, budget and picks never do, so grades
// are safe to share across accounts. Prices and availability are never stored
// here: they are always read fresh.
//
// A grade is keyed by what was graded and how:
//   listing id + photo hashes (in order) + public text hash   what was graded
//   stage (identity / condition, mode, output schema)         which question
//   model + rubric                                            how well
// The rubric is a named grading standard (see grade-rubrics.ts). Instructions
// registered under the same rubric are treated as equivalent, so rewording a
// prompt does not throw away earlier grades. Unregistered instructions only
// reuse grades made with exactly the same instructions.
//
// Storage is one JSON document per listing under the data folder. Writes go
// through writeJsonAtomic, so the azure-sql storage backend stores them as
// documents too; a dedicated table can replace this later without changing
// the find/save contract.

export interface GradeStage { analysisStage: string; analysisMode: string; schemaName: string }
export interface GradeRequest {
    listingId: string;
    stage: GradeStage;
    model: string;
    instructionsHash: string;
    schemaHash: string;
    textHash: string;
    /** sha256 of each photo's bytes, in the order the model saw them. A perceptual hash can be added beside it later. */
    photoHashes: string[];
}
export interface GradeReceipt { tier: string | null; usage: unknown; elapsedMs?: number }
export interface GradeRecord extends GradeRequest {
    version: 1;
    id: string;
    /** "schemaName@version" from grade-rubrics.ts when saved, or null when the instructions were not registered. Informational: matching reads the registry. */
    rubric: string | null;
    gradedAt: string;
    /** provider: paid for now. saved-answer: copied from an answer saved before the grade store existed. */
    source: "provider" | "saved-answer";
    receipt: GradeReceipt | null;
    output: unknown;
}
interface ListingGrades { version: 1; listingId: string; records: GradeRecord[] }

/** Stronger models can answer for weaker ones in the same stage. Unknown models only match themselves. */
const MODEL_RANK: Record<string, number> = { "gpt-5.4-mini": 0, "gpt-6-luna": 1, "gpt-6.1-terra": 2, "gpt-6.2-sol": 3, "gpt-6.3-astra": 4 };
const MAX_RECORDS_PER_LISTING = 40;

export const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");

/** The rubric a request's instructions belong to, or null when they are not registered. */
export function rubricFor(schemaName: string, instructionsHash: string, rubrics = GRADE_RUBRICS): string | null {
    const entry = rubrics[schemaName];
    if (!entry) return null;
    for (const [version, hashes] of Object.entries(entry)) if (hashes.includes(instructionsHash)) return `${schemaName}@${version}`;
    return null;
}

/** Whether a saved grade answers a request: same listing evidence and question, an equal or stronger model, the same rubric. */
export function gradeAnswers(record: GradeRecord, request: GradeRequest, rubrics = GRADE_RUBRICS): boolean {
    if (record.listingId !== request.listingId || record.textHash !== request.textHash || record.schemaHash !== request.schemaHash ||
        record.stage.analysisStage !== request.stage.analysisStage || record.stage.analysisMode !== request.stage.analysisMode ||
        record.stage.schemaName !== request.stage.schemaName ||
        record.photoHashes.length !== request.photoHashes.length || record.photoHashes.some((hash, index) => hash !== request.photoHashes[index])) return false;
    const have = MODEL_RANK[record.model], want = MODEL_RANK[request.model];
    if (record.model !== request.model && (have === undefined || want === undefined || have < want)) return false;
    if (record.instructionsHash === request.instructionsHash) return true;
    // Read the rubric from the registry now, so instructions registered later still link to earlier grades.
    const rubric = rubricFor(request.stage.schemaName, request.instructionsHash, rubrics);
    return rubric !== null && rubricFor(record.stage.schemaName, record.instructionsHash, rubrics) === rubric;
}

/** The grade request for one public listing analysis body, as built by publicListingAnalysisBody. */
export function gradeRequestFor(body: any, images: string[]): GradeRequest {
    const text = body?.input?.[0]?.content?.[0]?.text;
    const prompt = typeof text === "string" ? JSON.parse(text) : null;
    const schema = body?.text?.format;
    if (!prompt || typeof prompt.listingId !== "string" || typeof body.model !== "string" || typeof body.instructions !== "string" || typeof schema?.name !== "string")
        throw new Error("A grade request needs a public listing analysis body.");
    return {
        listingId: prompt.listingId,
        stage: { analysisStage: prompt.analysisStage, analysisMode: prompt.analysisMode, schemaName: schema.name },
        model: body.model,
        instructionsHash: sha256(body.instructions),
        schemaHash: sha256(JSON.stringify(schema.schema)),
        textHash: sha256(text),
        photoHashes: images.map(image => sha256(Buffer.from(image.slice(image.indexOf(",") + 1), "base64"))),
    };
}

export function createGradeStore({ directory = path.join(DATA_DIR, "grade-store"), now = () => new Date(), rubrics = GRADE_RUBRICS } = {}) {
    const locks = new Map<string, Promise<unknown>>();
    const warned = new Set<string>();
    const fileFor = (listingId: string) => {
        const match = /^v1\|(\d{9,15})\|0$/.exec(listingId);
        if (match) return path.join(directory, `${match[1]}.json`);
        // A user's own photos (the in-person grader), keyed by the hash of their bytes.
        const photo = /^photo\|([a-f0-9]{64})$/.exec(listingId);
        if (photo) return path.join(directory, `photo-${photo[1]}.json`);
        throw new Error("Grades are saved only for eBay listing ids and user photo hashes.");
    };
    async function read(listingId: string): Promise<ListingGrades> {
        let text: string;
        try { text = await readDataFile(fileFor(listingId), "utf8"); }
        catch (error) {
            if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { version: 1, listingId, records: [] };
            throw error;
        }
        let saved: ListingGrades;
        try { saved = JSON.parse(text); } catch (cause) { throw new StorageUnavailableError("A saved grade document is unreadable. No replacement grade was started.", { cause, scope: "listing" }); }
        if (saved?.version !== 1 || saved.listingId !== listingId || !Array.isArray(saved.records))
            throw new StorageUnavailableError("A saved grade document is invalid. No replacement grade was started.", { scope: "listing" });
        return saved;
    }
    /** One writer per listing in this process; the store is append-only per grade. */
    function serial<T>(listingId: string, work: () => Promise<T>): Promise<T> {
        const previous = locks.get(listingId) ?? Promise.resolve();
        const next = previous.then(work, work);
        const settled = next.catch(() => {});
        locks.set(listingId, settled);
        void settled.then(() => { if (locks.get(listingId) === settled) locks.delete(listingId); });
        return next;
    }

    return {
        /** The best saved grade that answers this request: strongest model first, then newest. */
        async find(request: GradeRequest): Promise<GradeRecord | null> {
            const { records } = await read(request.listingId);
            const matches = records.filter(record => record.output !== null && gradeAnswers(record, request, rubrics));
            matches.sort((a, b) => (MODEL_RANK[b.model] ?? -1) - (MODEL_RANK[a.model] ?? -1) || b.gradedAt.localeCompare(a.gradedAt));
            return matches[0] ?? null;
        },
        async save(request: GradeRequest, output: unknown, { source = "provider", receipt = null }: { source?: GradeRecord["source"]; receipt?: GradeReceipt | null } = {}): Promise<GradeRecord | null> {
            if (output === null || output === undefined) return null;
            const rubric = rubricFor(request.stage.schemaName, request.instructionsHash, rubrics);
            if (rubric === null && !warned.has(request.instructionsHash)) {
                warned.add(request.instructionsHash);
                console.log(`Grade store: instructions ${request.instructionsHash.slice(0, 12)} for ${request.stage.schemaName} are not in grade-rubrics.ts, so their grades are reused only for these exact instructions.`);
            }
            const record: GradeRecord = { version: 1, id: randomUUID(), ...request, rubric, gradedAt: now().toISOString(), source, receipt, output };
            return serial(request.listingId, async () => {
                const saved = await read(request.listingId);
                // The same answer saved twice (two consumers, or a replay) is kept once.
                if (saved.records.some(existing => existing.instructionsHash === record.instructionsHash && existing.model === record.model &&
                    gradeAnswers(existing, request, rubrics) && JSON.stringify(existing.output) === JSON.stringify(output))) return record;
                const records = [...saved.records, record];
                // Keep the newest grades; provider grades outlive copied ones.
                while (records.length > MAX_RECORDS_PER_LISTING) {
                    const copied = records.findIndex(item => item.source !== "provider");
                    records.splice(copied >= 0 ? copied : 0, 1);
                }
                await writeJsonAtomic(fileFor(request.listingId), { version: 1, listingId: request.listingId, records } satisfies ListingGrades);
                return record;
            });
        },
        async list(listingId: string): Promise<GradeRecord[]> { return (await read(listingId)).records; },
    };
}

export type GradeStore = ReturnType<typeof createGradeStore>;
export const gradeStore = createGradeStore();
