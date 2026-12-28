import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createHash, randomUUID } from "node:crypto";
import { DATA_DIR } from "../lib/paths.ts";
import { readCache, writeCache } from "../lib/cache.ts";
import { createSharedWork, saveInBackground } from "../lib/shared-work.ts";
import { requireLiveAi } from "../lib/saved-provider-evidence.ts";
import { StorageUnavailableError } from "../storage/index.ts";
import { aiSpending, requestTier, type SearchSpendStage } from "./spending.ts";
import { sqlAiDispatch, createSqlAiDispatch } from "./sql-dispatch.ts";
import { withStructuredAiSlot } from "./concurrency.ts";
import { getBudgetContext, withAiDispatchSignal, withAcceptedAiResponse } from "./usage-context.ts";
import { createAiCreditGate } from "./errors.ts";
import { appendEvidence } from "./durable.ts";
import { gradeStore, gradeRequestFor, rubricFor, sha256, type GradeReceipt, type GradeRequest } from "./grade-store.ts";
import { countInputTokens } from "./token-count.ts";
import { recordSpend, recordStep, settleBeside } from "../lib/search-timing.ts";

export const PREVIOUS_MODEL = "gpt-5.4-mini";
export const TEXT_MODEL = process.env.OPENAI_TEXT_MODEL ?? process.env.OPENAI_MODEL ?? "gpt-6-luna";
/** The finalist check uses the same model unless POKESCOUT_VERIFY_MODEL names a stronger one
 * (for example gpt-6.1-terra). The user went back to the cheaper model on December 18: a terra
 * re-grade of the leading copies cost about $1.30 a search against the 25-cent goal. */
export const VERIFY_MODEL = process.env.POKESCOUT_VERIFY_MODEL || TEXT_MODEL;
/** The Grade page's own model and thinking level. Searches never use them. The user chose the stronger model on
 * December 23: it put 33 of 55 new slabs within one grade of the label, against 23 before.
 * POKESCOUT_GRADE_MODEL=gpt-6-luna goes back to the cheaper one. */
export const GRADE_MODEL = process.env.POKESCOUT_GRADE_MODEL || "gpt-6.2-sol";
export const GRADE_EFFORT = process.env.POKESCOUT_GRADE_EFFORT || "low";
export const STRONGER_VERIFY = VERIFY_MODEL !== TEXT_MODEL;
/** Reads the copyright years when the photos hint at Shadowless: in a test the cheaper model dropped the "99" that proves it. */
export const YEARS_MODEL = process.env.POKESCOUT_YEARS_MODEL || "gpt-6.2-sol";
/** The second look at a slab label the first reading left in doubt. A repeat by the same model can repeat its mistake: on
 * 61 slabs the stronger one read every grade. It accepts no "none" effort, so that look thinks at "low".
 * A doubt about the printing alone was not part of that test and stays with the first model. */
export const LABEL_MODEL = process.env.POKESCOUT_LABEL_MODEL || "gpt-6.2-sol";
const creditGate = createAiCreditGate();
const shared = createSharedWork();
const publicListingDispatch = createSqlAiDispatch({ scope: () => "public-listing-analysis:v1" });

interface TextRequest { prompt: string; instructions: string; schema: Record<string, unknown>; schemaName: string }
interface VisualRequest extends TextRequest { images: string[]; effort?: "none" | "low" }
/** Preserve mini's original request keys. For Luna, avoid cache writes on one-off seller photos. */
const promptCache = (step: string) => TEXT_MODEL === PREVIOUS_MODEL
    ? { prompt_cache_key: `pokescout:${step}` } : { prompt_cache_options: { mode: "explicit" } };

// Explicit caching needs at least 1,024 tokens before the breakpoint; shorter instructions are sent as they are.
const CACHEABLE_INSTRUCTION_CHARS = 4_500;
/** The request as sent. The saved-answer key keeps using the canonical body,
 * so accepted answers still match. Long fixed instructions move into a leading
 * developer message that ends at a cache breakpoint: every listing after the
 * first in 30 minutes reads them at a tenth of the input price. */
export function wireBody(body: Record<string, unknown>): Record<string, unknown> {
    const { instructions, input, ...rest } = body;
    if (body.model === PREVIOUS_MODEL || typeof instructions !== "string" || instructions.length < CACHEABLE_INSTRUCTION_CHARS || !Array.isArray(input)) return body;
    return { ...rest, prompt_cache_options: { mode: "explicit", ttl: "30m" },
        input: [{ role: "developer", content: [{ type: "input_text", text: instructions, prompt_cache_breakpoint: { mode: "explicit" } }] }, ...input] };
}

/** A copy of plain JSON data that shares its strings. A full check can carry 20 MB of photos, so each
 * extra copy of the text held while many checks wait for a reply can use up a small server's memory. */
function snapshot<T>(value: T): T {
    if (Array.isArray(value)) return value.map(snapshot) as T;
    return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)
        .map(([key, item]) => [key, snapshot(item)])) as T : value;
}

const responseKey = (prefix: string, body: Record<string, unknown>) =>
    `${prefix}:${createHash("sha256").update(JSON.stringify(body)).digest("hex")}`;

/** Later grading instructions were never sent to the previous model, so there is no answer of its to look for. */
function writtenForThisModel(body: Record<string, unknown>): boolean {
    const name = (body.text as { format?: { name?: string } } | undefined)?.format?.name;
    const rubric = name && typeof body.instructions === "string" ? rubricFor(name, sha256(body.instructions)) : null;
    return rubric !== null && !rubric.endsWith("@1");
}

/** Only the model and its cache settings changed. Rebuild the original key in
 * its exact property order, including the original image bytes and schema. */
async function readAnswer(prefix: string, body: Record<string, unknown>, key: string) {
    type Answer = { version: number; output: unknown };
    const current = readCache<Answer>(key, Infinity);
    let earlier: Promise<Answer | null> | null = null;
    if (body.model === "gpt-6-luna" && !writtenForThisModel(body)) {
        const { model, service_tier, prompt_cache_options, ...rest } = body;
        const step = (rest.metadata as { app_step: string }).app_step;
        const previous = { model: PREVIOUS_MODEL, service_tier, prompt_cache_key: `pokescout:${step}`, ...rest };
        earlier = readCache<Answer>(responseKey(prefix, previous), Infinity);
    }
    // Both are looked up at once: a new listing has neither, and each look is a trip to storage.
    earlier?.catch(() => {});
    const saved = await current ?? await earlier;
    if (saved !== null && (saved.version !== 1 || !Object.hasOwn(saved, "output")))
        throw new StorageUnavailableError("Saved AI evidence is invalid. No replacement analysis was started.");
    return saved;
}

/** A paid response was saved, but it did not contain a usable assessment.
 * This is a per-listing evidence failure, never a budget or transport failure. */
export class StructuredAiResponseError extends Error {}

export function parseStructuredAiResponse(result: any, label: string): unknown {
    if (result?.status !== "completed" || !Array.isArray(result.output))
        throw new StructuredAiResponseError(`${label} did not complete.`);
    const content = result.output.flatMap((item: any) => Array.isArray(item?.content) ? item.content : []);
    if (content.some((part: any) => part?.type === "refusal")) throw new StructuredAiResponseError(`${label} was refused.`);
    const output = content.filter((part: any) => part?.type === "output_text").map((part: any) => part.text).join("");
    try { return JSON.parse(output); }
    catch { throw new StructuredAiResponseError(`${label} returned incomplete JSON.`); }
}

// A small Responses transport using the retained spending and durable task
// claims. No SDK retries, tools, mutable context or background work.
export async function runTextStructured(request: TextRequest, signal?: AbortSignal): Promise<unknown> {
    const body = {
        model: TEXT_MODEL, service_tier: "default", ...promptCache("Interpret card search"),
        store: false, max_output_tokens: 900, reasoning: { effort: "none" },
        metadata: { app_step: "Interpret card search" }, instructions: request.instructions,
        input: [{ role: "user", content: [{ type: "input_text", text: request.prompt }] }],
        text: { format: { type: "json_schema", name: request.schemaName, strict: true, schema: request.schema } },
    };
    return runStructured(body, "card-search-interpretation:v1", "Interpret card search", "Search interpretation", "prepare", signal);
}

/** Inline bytes keep exact token counting, dispatch and cached evidence identical. */
export async function runVisualStructured(request: VisualRequest, signal?: AbortSignal, step: "Review listing photos" | "Check listing photo" = "Review listing photos"): Promise<unknown> {
    if (!Array.isArray(request.images) || request.images.length < 1 || request.images.length > 3 || request.images.some(image => {
        if (typeof image !== "string") return true;
        const match = /^data:image\/(jpeg|png|webp);base64,([a-z0-9+/]+={0,2})$/i.exec(image);
        return !match || match[2].length % 4 !== 0 || Buffer.byteLength(match[2], "base64") > 4 * 1024 * 1024;
    })) throw new Error("Photo review needs one to three bounded inline listing images.");
    const body = {
        model: TEXT_MODEL, service_tier: "default", ...promptCache(step),
        store: false, max_output_tokens: 1600, reasoning: { effort: request.effort ?? "none" },
        metadata: { app_step: step }, instructions: request.instructions,
        input: [{ role: "user", content: [{ type: "input_text", text: request.prompt },
            ...request.images.map(image => ({ type: "input_image", image_url: image, detail: "high" }))] }],
        text: { format: { type: "json_schema", name: request.schemaName, strict: true, schema: request.schema } },
    };
    // The graded photo check runs once per listing during review. Its spend
    // counts against the review ceiling, not the small one for preparing a search.
    return runStructured(body, "card-listing-photo-review:v1", step, "Listing photo review", step === "Check listing photo" ? "review" : "prepare", signal);
}

/** Only this bounded, publicly sourced listing shape may use the shared namespace.
 * User criteria, prices, destinations, chat and accounting context are never in its body. */
export function publicListingAnalysisBody(request: VisualRequest, includeSourceFingerprint = true): Record<string, unknown> {
    let prompt: any;
    try { prompt = JSON.parse(request.prompt); } catch { throw new Error("Invalid public listing evidence."); }
    const keys = ["listingId", "sourceFingerprint", "listingTitle", "itemSpecifics", "sellerCondition", "conditionNotes", "photoOrder", "analysisMode", "analysisStage", "identityEvidence", "closerLook", "sellerWords"];
    if (!prompt || typeof prompt !== "object" || Array.isArray(prompt) || Object.keys(prompt).some(key => !keys.includes(key)) ||
        !/^v1\|\d{9,15}\|0$/.test(prompt.listingId) || !/^[a-f0-9]{64}$/.test(prompt.sourceFingerprint) ||
        typeof prompt.listingTitle !== "string" || prompt.listingTitle.length > 500 ||
        !(["initial", "deep"].includes(prompt.analysisMode) || prompt.analysisMode === "verify" && prompt.analysisStage === "condition") || !["identity", "condition"].includes(prompt.analysisStage) ||
        // Stage 1 identity, the graded label read, and the stage 2 full assessment (also used for the finalist second look).
        !(prompt.analysisStage === "identity" ? ["listing_identity_reading_v2", ...(prompt.analysisMode === "deep" ? ["listing_slab_label_v3"] : [])]
            : prompt.analysisMode === "initial" ? [] : ["listing_full_assessment_v2"]).includes(request.schemaName) ||
        prompt.closerLook !== undefined && !["answer", "printing", "years", "stamp", "wear", "slab-label"].includes(prompt.closerLook) ||
        prompt.sellerWords !== undefined && (!prompt.closerLook || typeof prompt.sellerWords !== "string" || prompt.sellerWords.length > 1500) ||
        !prompt.itemSpecifics || typeof prompt.itemSpecifics !== "object" || Array.isArray(prompt.itemSpecifics) ||
        Object.entries(prompt.itemSpecifics).length > 60 || Object.entries(prompt.itemSpecifics).some(([key, value]) => key.length > 100 || typeof value !== "string" || value.length > 300) ||
        typeof prompt.sellerCondition !== "string" || prompt.sellerCondition.length > 300 ||
        !Array.isArray(prompt.conditionNotes) || prompt.conditionNotes.length > 20 || prompt.conditionNotes.some((note: unknown) => typeof note !== "string" || note.length > 300) ||
        !Array.isArray(prompt.photoOrder) || !Array.isArray(request.images) || prompt.photoOrder.length !== request.images.length ||
        prompt.photoOrder.some((index: unknown, n: number) => index !== n + 1)) throw new Error("Invalid public listing evidence.");
    if (prompt.analysisStage !== "condition" ? Object.hasOwn(prompt, "identityEvidence") :
        !prompt.identityEvidence || typeof prompt.identityEvidence !== "object" || Array.isArray(prompt.identityEvidence) ||
        Object.keys(prompt.identityEvidence).length !== 5 || ["name", "number", "set", "release", "edition"].some(key =>
            !Object.hasOwn(prompt.identityEvidence, key) || prompt.identityEvidence[key] !== null &&
            (typeof prompt.identityEvidence[key] !== "string" || prompt.identityEvidence[key].length > 100)))
        throw new Error("Invalid public identity evidence.");
    let imageBytes = 0;
    if (!request.images.length || request.images.length > (prompt.analysisMode !== "initial" ? 100 : 6) || request.images.some(image => {
        const match = typeof image === "string" && /^data:image\/(jpeg|png|webp);base64,([a-z0-9+/]+={0,2})$/i.exec(image);
        if (!match || match[2].length % 4 !== 0) return true;
        const bytes = Buffer.byteLength(match[2], "base64"); imageBytes += bytes;
        return bytes > 4 * 1024 * 1024 || imageBytes > 20 * 1024 * 1024;
    })) throw new Error("Public listing photos exceed the bounded review payload.");
    // Rebuild in fixed order so incidental object insertion order cannot buy a duplicate analysis.
    const publicPrompt = { listingId: prompt.listingId, ...(includeSourceFingerprint && { sourceFingerprint: prompt.sourceFingerprint }), listingTitle: prompt.listingTitle,
        itemSpecifics: Object.fromEntries(Object.entries(prompt.itemSpecifics).sort(([a], [b]) => a.localeCompare(b))),
        sellerCondition: prompt.sellerCondition, conditionNotes: prompt.conditionNotes, photoOrder: prompt.photoOrder, analysisMode: prompt.analysisMode,
        analysisStage: prompt.analysisStage, ...(prompt.analysisStage === "condition" && { identityEvidence: Object.fromEntries(
            ["name", "number", "set", "release", "edition"].map(key => [key, prompt.identityEvidence[key]])) }),
        ...(prompt.closerLook && { closerLook: prompt.closerLook }), ...(prompt.sellerWords && { sellerWords: prompt.sellerWords }) };
    return {
        model: prompt.analysisMode === "verify" ? VERIFY_MODEL : prompt.closerLook === "years" ? YEARS_MODEL : prompt.closerLook === "slab-label" ? LABEL_MODEL : TEXT_MODEL, service_tier: "default", ...promptCache(publicListingStep(prompt.analysisStage)),
        store: false, max_output_tokens: prompt.analysisStage === "identity" ? 3600 : 9000,
        // Phase 2 (full condition and grade) thinks before answering so its grades follow its findings.
        reasoning: { effort: prompt.analysisStage === "condition" || prompt.closerLook === "slab-label" ? "low" : "none" },
        metadata: { app_step: publicListingStep(prompt.analysisStage) }, instructions: request.instructions,
        input: [{ role: "user", content: [{ type: "input_text", text: JSON.stringify(publicPrompt) },
            ...request.images.map(image => ({ type: "input_image", image_url: image, detail: "high" }))] }],
        text: { format: { type: "json_schema", name: request.schemaName, strict: true, schema: request.schema } },
    };
}

/** The same body without the listing's source fingerprint, exactly as publicListingAnalysisBody(request, false)
 * builds it. Checking megabytes of photos a second time only cost processor time. */
function withoutSourceFingerprint(body: Record<string, unknown>): Record<string, unknown> {
    const [{ role, content: [text, ...images] }] = body.input as [{ role: string; content: [{ type: string; text: string }, ...unknown[]] }];
    const { sourceFingerprint: _fingerprint, ...prompt } = JSON.parse(text.text);
    return { ...body, input: [{ role, content: [{ ...text, text: JSON.stringify(prompt) }, ...images] }] };
}

function publicListingStep(stage: string) {
    return stage === "identity" ? "Confirm listing identity" : "Review listing condition";
}

export async function runPublicListingAnalysis(request: VisualRequest, signal?: AbortSignal): Promise<unknown> {
    const body = publicListingAnalysisBody(request);
    const { analysisStage, analysisMode } = JSON.parse(request.prompt);
    const step = analysisMode === "verify" ? "Verify finalist condition" : publicListingStep(analysisStage);
    // Keep the original dispatch identity so accepted answers and unresolved claims remain authoritative.
    const content = withoutSourceFingerprint(body);
    const prefix = "public-listing-analysis:v1";
    const key = responseKey(prefix, content);
    // The shared grade store answers first: a grade of the same photos and text, for the same
    // question, by an equal or stronger model under the same rubric, from any search or account.
    const grade = gradeRequestFor(content, request.images);
    return shared(key, async active => {
        const fresh = process.env.POKESCOUT_AI_FRESH === "1";
        // Looked up beside the grade, because a new listing has neither.
        const answered = fresh ? null : readAnswer(prefix, content, key);
        answered?.catch(() => {});
        const stored = fresh ? null : await gradeStore.find(grade);
        if (stored) {
            logUsage({ step, model: stored.model, images: request.images.length, reused: true, gradeStore: stored.id });
            return stored.output;
        }
        const prior = await answered;
        if (prior !== null) {
            await gradeStore.save(grade, prior.output, { source: "saved-answer" });
            return prior.output;
        }
        if (batchCollector) {
            batchCollector({ context: getBudgetContext(), key, grade, step, images: request.images.length, body: wireBody(body) });
            throw new DeferredForBatch("This photo check was queued for the overnight batch.");
        }
        let receipt: GradeReceipt | null = null;
        const output = await runStructured(body, prefix, step, "Listing analysis",
            analysisMode === "verify" ? "verify" : "review", active, publicListingDispatch, settled => { receipt = settled; });
        // The paid answer itself is already saved. Until these copies are, the same question finds that one.
        saveInBackground(Promise.all([writeCache(key, { version: 1, output }), gradeStore.save(grade, output, { receipt })]),
            "A photo check could not be added to the shared grades. Its paid answer is saved.");
        return output;
    }, signal);
}

/** Overnight pre-grading (scripts/overnight-grade.ts). While a collector is set, a listing photo check the
 * grade store cannot answer is handed to it for OpenAI's Batch API instead of being sent, and the review
 * fails as deferred. The batch answer is saved under the same keys, so the daytime search reuses it. */
export interface DeferredAnalysis { context: ReturnType<typeof getBudgetContext>; key: string; grade: GradeRequest; step: string; images: number; body: Record<string, unknown> }
export type ReservedAnalysis = DeferredAnalysis & { reservation: Awaited<ReturnType<typeof aiSpending.reserve>> };
/** Keep the originating search's allowance. Unsubmitted batch items cannot
 * wait for earlier items to settle because the batch has not been sent. */
export async function reserveBatchItem(item: DeferredAnalysis, tokens: number | null): Promise<ReservedAnalysis> {
    const reservation = await aiSpending.reserve(item.body, { ...item.context, rawSearch: true }, "review", undefined, tokens, false);
    return { ...item, reservation };
}
export class DeferredForBatch extends Error {}
let batchCollector: ((item: DeferredAnalysis) => void) | null = null;
export function setBatchCollector(collector: ((item: DeferredAnalysis) => void) | null) { batchCollector = collector; }
/** Saves one Batch API answer like a live one: spending ledger at the batch price, usage log, saved answer and grade store. */
export async function saveBatchAnswer(item: ReservedAnalysis, result: any): Promise<boolean> {
    await aiSpending.settle(item.reservation, { ...result, service_tier: "batch" });
    logUsage({ step: item.step, model: String(item.body.model), images: item.images, status: 200, tier: "batch", usage: result?.usage ?? null, batch: true });
    let output: unknown;
    try { output = parseStructuredAiResponse(result, "Listing analysis"); }
    catch (error) {
        if (!(error instanceof StructuredAiResponseError)) throw error;
        await writeCache(item.key, { version: 1, output: null });
        return false;
    }
    await writeCache(item.key, { version: 1, output });
    await gradeStore.save(item.grade, output, { receipt: { tier: "batch", usage: result?.usage ?? null } });
    return true;
}

/** The in-person grader: a user's own photos of their own card (front, optional back and close-ups).
 * Private to the account, never sent through publicListingDispatch. */
export const userPhotoGradeBody = (request: VisualRequest) => ownPhotosBody(request, "Grade card photo", 12);
export type OwnPhotoStep = "Grade card photo" | "Choose mint photos" | "Read mint note" | "Final mint look";
function ownPhotosBody(request: VisualRequest, step: OwnPhotoStep, most: number): Record<string, unknown> {
    if (!Array.isArray(request.images) || request.images.length < 2 || request.images.length > most || request.images.some(image => {
        const match = typeof image === "string" && /^data:image\/(jpeg|png|webp);base64,([a-z0-9+/]+={0,2})$/i.exec(image);
        return !match || match[2].length % 4 !== 0 || Buffer.byteLength(match[2], "base64") > 4 * 1024 * 1024;
    })) throw new Error("A photo grade needs a front, a back and a bounded number of inline photos.");
    return { model: GRADE_MODEL, service_tier: "default", ...promptCache(step), store: false, max_output_tokens: 6500,
        // Like the listing condition check, it thinks before answering so its grades follow its findings.
        reasoning: { effort: GRADE_EFFORT }, metadata: { app_step: step }, instructions: request.instructions,
        input: [{ role: "user", content: [{ type: "input_text", text: request.prompt },
            ...request.images.map(image => ({ type: "input_image", image_url: image, detail: "high" }))] }],
        text: { format: { type: "json_schema", name: request.schemaName, strict: true, schema: request.schema } } };
}
export function runUserPhotoGrade(request: VisualRequest, signal?: AbortSignal, onSettled?: (receipt: GradeReceipt) => void,
    /** Whether a saved answer is worth reusing. An unreadable one would otherwise answer every retry of the same photos. */
    usable?: (output: unknown) => boolean, stage: "grade" | "verify" | "best-deal" = "grade"): Promise<unknown> {
    return runStructured(userPhotoGradeBody(request), "user-photo-grade:v1", "Grade card photo", "Photo grade", stage, signal, sqlAiDispatch, onSettled, usable);
}

/** The closer look at a card that could be mint (server/grading/mint-check.ts). The final look reads the first photos and every new one. */
export const MAX_MINT_PHOTOS = 24;
export function runMintCheck(request: VisualRequest, step: Exclude<OwnPhotoStep, "Grade card photo">, signal?: AbortSignal, usable?: (output: unknown) => boolean): Promise<unknown> {
    return runStructured(ownPhotosBody(request, step, MAX_MINT_PHOTOS), "mint-check:v1", step, "Mint check", "mint", signal, sqlAiDispatch, undefined, usable);
}

/** One private photo of the user's own card, read by the cheap model without reasoning. */
function privatePhotoBody(request: VisualRequest, step: string, maximum: number): Record<string, unknown> {
    const image = request.images[0];
    const match = request.images.length === 1 && typeof image === "string" && /^data:image\/(jpeg|png|webp);base64,([a-z0-9+/]+={0,2})$/i.exec(image);
    if (!match || match[2]!.length % 4 !== 0 || Buffer.byteLength(match[2]!, "base64") > 4 * 1024 * 1024) throw new Error(`${step} needs one bounded inline photo.`);
    return { model: TEXT_MODEL, service_tier: "default", ...promptCache(step), store: false, max_output_tokens: maximum,
        reasoning: { effort: "none" }, metadata: { app_step: step }, instructions: request.instructions,
        input: [{ role: "user", content: [{ type: "input_text", text: request.prompt }, { type: "input_image", image_url: image, detail: "high" }] }],
        text: { format: { type: "json_schema", name: request.schemaName, strict: true, schema: request.schema } } };
}
/** Check value's quick scan: one front photo of the user's own card, read for identity and a rough condition. Private. */
export function cardScanBody(request: VisualRequest): Record<string, unknown> {
    if (request.images.length !== 1) throw new Error("A card scan needs one bounded inline photo.");
    return privatePhotoBody(request, "Scan card for value", 700);
}
export function runCardScan(request: VisualRequest, signal?: AbortSignal): Promise<unknown> {
    return runStructured(cardScanBody(request), "card-value-scan:v1", "Scan card for value", "Card scan", "value", signal);
}
/** Training photo intake, on the owner's own photos only (never eBay's): find the cards in a photo
 * when local image code can't, and label each straightened card. Batch work, so it may use Flex. */
export type TrainingStep = "Find cards in photo" | "Label training card";
export function runTrainingPhoto(request: VisualRequest, step: TrainingStep, signal?: AbortSignal): Promise<unknown> {
    return runStructured(privatePhotoBody(request, step, step === "Find cards in photo" ? 1500 : 700), "training-intake:v1", step, step, "value", signal);
}

function privateTextBody(request: TextRequest, step: string, maximum: number, effort: "none" | "low" = "none") {
    return { model: TEXT_MODEL, service_tier: "default", ...promptCache(step), store: false, max_output_tokens: maximum,
        reasoning: { effort }, metadata: { app_step: step }, instructions: request.instructions,
        input: [{ role: "user", content: [{ type: "input_text", text: request.prompt }] }],
        text: { format: { type: "json_schema", name: request.schemaName, strict: true, schema: request.schema } } };
}
/** Listing conversations are private, never sent through publicListingDispatch. */
export function runListingChatStructured(request: TextRequest, signal?: AbortSignal): Promise<unknown> {
    return runStructured(privateTextBody(request, "Ask about a card", 1200), "private-listing-chat:v1", "Ask about a card", "Card answer", "chat", signal);
}
/** Check value's read of sold-listing titles (public text, no photos): a batch of titles a call, each saved by sale id (server/value/condition.ts). */
export function runSaleTitleRead(request: TextRequest, signal?: AbortSignal): Promise<unknown> {
    return runStructured(privateTextBody(request, "Read sale titles", 3000), "sale-title-read:v1", "Read sale titles", "Sale title read", "titles", signal);
}
export function runDealSelectionStructured(request: TextRequest, signal?: AbortSignal): Promise<unknown> {
    return runStructured(privateTextBody(request, "Compare card offers", 4000, "low"), "private-card-deal-selection:v1", "Compare card offers", "Deal comparison", "compare", signal);
}

const FLEX_TIMEOUT_MS = 45_000;
// Calls that gate everything after them: Flex queues them for seconds to save
// fractions of a cent. The finalist checks and comparison are a handful of
// calls at the end of a search; on Flex they added about 90 seconds for under a cent.
const STANDARD_TIER_STEPS = new Set(["Interpret card search", "Check listing photo", "Verify finalist condition", "Compare card offers", "Grade card photo", "Scan card for value", "Read sale titles"]);
const CONDITION_FLEX_TIMEOUT_MS = 65_000;

async function flexCapacityRejection(response: Response): Promise<boolean> {
    if (response.status !== 429) return false;
    const reply = await response.clone().json().catch(() => null);
    if (!reply?.error || reply.id != null || reply.status != null || reply.output != null || reply.usage != null) return false;
    return [reply.error.code, reply.error.type].some(code => code === "resource_unavailable" || code === "flex_unavailable");
}
/** No billable attempt reached the provider. An unsent fallback can also follow a confirmed capacity refusal. */
export const NOT_SENT_RECEIPT = Object.freeze({ service_tier: "default", usage: Object.freeze({ input_tokens: 0, output_tokens: 0,
    input_tokens_details: Object.freeze({ cached_tokens: 0, cache_write_tokens: 0 }) }) });
async function settleUnsent(reservation: Awaited<ReturnType<typeof aiSpending.reserve>> | null) {
    try { await withAcceptedAiResponse(() => aiSpending.settle(reservation, NOT_SENT_RECEIPT)); }
    catch { console.error("An unsent AI request kept its reservation."); }
}
/** Diagnostics are append-only; the spending ledger remains authoritative. Lines from the same second are added together. */
const usageLines = new Map<string, string>();
function logUsage(entry: Record<string, unknown>) {
    const at = new Date().toISOString(), file = path.join(DATA_DIR, "ai-usage", `${at.slice(0, 10)}.ndjson`);
    const line = JSON.stringify({ ...getBudgetContext(), at, ...entry }) + "\n", waiting = usageLines.get(file);
    usageLines.set(file, (waiting ?? "") + line);
    if (waiting !== undefined) return;
    saveInBackground(delay(1_000).then(() => {
        const lines = usageLines.get(file)!;
        usageLines.delete(file);
        return appendEvidence(file, lines);
    }), "AI usage diagnostics could not be recorded; the spending ledger was retained.");
}
async function runStructured(body: Record<string, unknown>, prefix: string, step: string, label: string, stage: SearchSpendStage, signal?: AbortSignal, dispatch = sqlAiDispatch,
    onSettled?: (receipt: GradeReceipt) => void, usable: (output: unknown) => boolean = () => true): Promise<unknown> {
    // The exact immutable snapshot counted below is also the one sent to the
    // provider, even if a caller mutates its original request while awaiting.
    const wire = wireBody(snapshot(body));
    const hash = createHash("sha256").update(JSON.stringify(body)).digest("hex");
    const key = `${prefix}:${hash}`;
    signal?.throwIfAborted();
    const images = (body.input as { content: { type: string }[] }[]).reduce((sum, message) => sum + message.content.filter(part => part.type === "input_image").length, 0);
    const answer = await shared(key, async active => {
        // POKESCOUT_AI_FRESH=1 (model comparisons) asks again instead of reusing a saved answer.
        const saved = process.env.POKESCOUT_AI_FRESH === "1" ? null : await readAnswer(prefix, body, key);
        // An unusable saved answer is asked for again only where the caller says a person chose to retry.
        const rejected = saved !== null && !usable(saved.output);
        if (saved !== null && !rejected) {
            // A saved answer costs nothing; log it so a warm repeat search does not look like missing work.
            logUsage({ step, images, inputHash: hash, reused: true });
            return saved.output;
        }
        active.throwIfAborted();
        await requireLiveAi();
        active.throwIfAborted();
        creditGate.check();
        const apiKey = process.env.OPENAI_API_KEY?.trim();
        if (!apiKey) throw new Error(`OpenAI is not configured for ${label.toLowerCase()}.`);
        let reserveMs = 0;
        const queuedAt = performance.now();
        let slotMs = 0;
        let flexFallback: string | undefined, flexElapsedMs: number | undefined, sentAt = 0;
        let countedTokens: number | null = null, countElapsedMs: number | undefined;
        let reservation: Awaited<ReturnType<typeof aiSpending.reserve>> | null = null;
        // Transfer ownership before awaiting storage. A later dispatch failure
        // cannot rebook a receipt already being settled in the background.
        function takeReservation() {
            const ticket = reservation;
            reservation = null;
            return ticket;
        }
        // A hold whose next request is unsent and has no earlier billable attempt can be returned.
        let unsent: Awaited<ReturnType<typeof aiSpending.reserve>> | null = null;
        const response = await withStructuredAiSlot(() => withAiDispatchSignal(active, () => dispatch(rejected ? { ...body, retry: randomUUID() } : body, async beforeSend => {
            slotMs = Math.round(performance.now() - queuedAt);
            const context = getBudgetContext();
            const tier = requestTier(context, stage);
            const payload = tier === "fast" && wire.service_tier === "default" ? { ...wire, service_tier: "priority" } : wire;
            // Without a count, a request with photos sets aside the model's whole context: about a dollar of the day's
            // shared budget for a call that costs a fraction of a cent.
            if (images) {
                const countStarted = performance.now();
                countedTokens = await countInputTokens(wire, apiKey, active);
                countElapsedMs = Math.round(performance.now() - countStarted);
            }
            const reserving = performance.now();
            reservation = unsent = await aiSpending.reserve(payload, context, stage, active, countedTokens);
            reserveMs = Math.round(performance.now() - reserving);
            active.throwIfAborted();
            await beforeSend();
            active.throwIfAborted();
            sentAt = performance.now();
            // Once accepted, finish saving the paid answer even if the browser stops.
            const send = (request: Record<string, unknown>, milliseconds: number) => (unsent = null, fetch("https://api.openai.com/v1/responses", { method: "POST", redirect: "error",
                headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
                // As bytes, so the text form of the photos is not also held until the reply.
                body: Buffer.from(JSON.stringify(request)), signal: AbortSignal.timeout(milliseconds) }));
            // Flex is OpenAI's half-price, lower-priority tier. The saved-answer key
            // still uses the normal body, so earlier answers keep matching. When flex
            // is busy, unavailable or slow, the same request is sent once at the normal tier.
            if (body.service_tier === "default" && tier === "flex" && !STANDARD_TIER_STEPS.has(step)) {
                const started = performance.now();
                let reuseHold = false;
                try {
                    const timeout = step === "Review listing condition" ? CONDITION_FLEX_TIMEOUT_MS : FLEX_TIMEOUT_MS;
                    const flex = await send({ ...wire, service_tier: "flex" }, timeout);
                    if (flex.ok) return flex;
                    reuseHold = await flexCapacityRejection(flex);
                    flexFallback = reuseHold ? "capacity" : `http-${flex.status}`;
                    await flex.body?.cancel().catch(() => {});
                } catch (error) {
                    if (!(error instanceof DOMException && error.name === "TimeoutError")) throw error;
                    flexFallback = "timeout";
                } finally { flexElapsedMs = Math.round(performance.now() - started); }
                // A confirmed capacity rejection is unbilled. Its outstanding hold covers the same standard-tier payload.
                // Until send clears this marker, cancellation leaves that fallback unsent.
                if (reuseHold) unsent = reservation;
                active.throwIfAborted();
                // Any other abandoned Flex request may still be billed, so its hold is booked as spent before the retry is held.
                if (!reuseHold) {
                    const { searchId, listingId } = getBudgetContext();
                    const flexTicket = takeReservation();
                    recordSpend(searchId, step, listingId, await withAcceptedAiResponse(() => aiSpending.settle(flexTicket, null)));
                    reservation = unsent = await aiSpending.reserve(payload, context, stage, active, countedTokens);
                    active.throwIfAborted();
                }
            }
            return send(payload, 70_000);
        }, active, async (reply, result) => {
            const received = performance.now();
            const processing = reply.headers.get("openai-processing-ms");
            const { searchId, listingId } = getBudgetContext();
            onSettled?.({ tier: typeof result?.service_tier === "string" ? result.service_tier : null, usage: result?.usage ?? null, elapsedMs: Math.round(received - sentAt) });
            // The answer is paid for and its whole hold still counts, so a search uses it while the exact cost is booked.
            // The search waits for these bookings before it reports what it spent. Other callers wait for each one.
            const ticket = takeReservation();
            if (!ticket) return;
            await settleBeside(searchId, withAcceptedAiResponse(() => aiSpending.settle(ticket, result))
                .catch(() => { console.error("AI spending reconciliation retained its reservation."); return null; }).then(paid => {
                // Response body has been read. Keep the original end-to-end clock for historical comparisons.
                const settled = performance.now();
                recordSpend(searchId, step, listingId, paid);
                recordStep(searchId, "slot", slotMs); recordStep(searchId, "reserve", reserveMs);
                if (countElapsedMs !== undefined) recordStep(searchId, "count", countElapsedMs);
                recordStep(searchId, "provider", received - sentAt); recordStep(searchId, "settle", settled - received);
                logUsage({ step, model: String(body.model), images, inputHash: hash, elapsedMs: Math.round(settled - sentAt), flexElapsedMs, flexFallback,
                    slotMs, reserveMs, responseMs: Math.round(received - sentAt), settlementMs: Math.round(settled - received),
                    ...(processing && /^\d{1,9}$/.test(processing) && { providerMs: Number(processing) }),
                    ...(countElapsedMs !== undefined && { inputTokensPreflight: countedTokens, countElapsedMs }),
                    status: reply.status, tier: result?.service_tier ?? null, usage: result?.usage ?? null });
            }));
        }).catch(async error => {
            // Dispatch has already handled its evidence claim. Once fetch was
            // entered a transport error cannot establish that the call was free.
            const ticket = takeReservation();
            if (ticket && ticket === unsent) await settleUnsent(unsent);
            else if (ticket) {
                try {
                    const paid = await withAcceptedAiResponse(() => aiSpending.settle(ticket, null));
                    const { searchId, listingId } = getBudgetContext();
                    recordSpend(searchId, step, listingId, paid);
                } catch { console.error("AI spending reconciliation retained its reservation."); }
            }
            throw error;
        })), active);
        const result: any = await response.json();
        creditGate.reject(result);
        if (!response.ok) throw new Error(`${label} provider returned HTTP ${response.status}.`);
        let parsed: unknown;
        try { parsed = parseStructuredAiResponse(result, label); } catch (error) {
            if (!(error instanceof StructuredAiResponseError)) throw error;
            await writeCache(key, { version: 1, output: null });
            throw error;
        }
        // Cache before semantic validation: an invalid paid answer must not be bought again.
        await writeCache(key, { version: 1, output: parsed });
        return parsed;
    }, signal);
    signal?.throwIfAborted();
    return answer;
}
