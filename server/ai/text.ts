import path from "node:path";
import { createHash } from "node:crypto";
import { DATA_DIR } from "../lib/paths.ts";
import { readCache, writeCache } from "../lib/cache.ts";
import { createSharedWork } from "../lib/shared-work.ts";
import { requireLiveProvider } from "../lib/saved-provider-evidence.ts";
import { StorageUnavailableError } from "../storage/index.ts";
import { aiSpending } from "./spending.ts";
import { sqlAiDispatch, createSqlAiDispatch } from "./sql-dispatch.ts";
import { withStructuredAiSlot } from "./concurrency.ts";
import { getBudgetContext, withAiDispatchSignal, withAcceptedAiResponse } from "./usage-context.ts";
import { createAiCreditGate } from "./errors.ts";
import { appendEvidence } from "./durable.ts";

export const TEXT_MODEL = process.env.OPENAI_TEXT_MODEL ?? process.env.OPENAI_MODEL ?? "gpt-5.4-mini";
const creditGate = createAiCreditGate();
const shared = createSharedWork();
const publicListingDispatch = createSqlAiDispatch({ scope: () => "public-listing-analysis:v1" });

interface TextRequest { prompt: string; instructions: string; schema: Record<string, unknown>; schemaName: string }
interface VisualRequest extends TextRequest { images: string[] }

// A small Responses transport using the retained spending and durable task
// claims. No SDK retries, tools, mutable context or background work.
export async function runTextStructured(request: TextRequest, signal?: AbortSignal): Promise<unknown> {
    const body = {
        model: TEXT_MODEL, service_tier: "default", ...(TEXT_MODEL === "gpt-5.4-mini" ? {} : { prompt_cache_options: { mode: "explicit", ttl: "30m" } }),
        store: false, max_output_tokens: 900, reasoning: { effort: "none" },
        metadata: { app_step: "Interpret card search" }, instructions: request.instructions,
        input: [{ role: "user", content: [{ type: "input_text", text: request.prompt }] }],
        text: { format: { type: "json_schema", name: request.schemaName, strict: true, schema: request.schema } },
    };
    return runStructured(body, "card-search-interpretation:v1", "Interpret card search", "Search interpretation", signal);
}

/** Inline bytes keep exact token counting, dispatch and cached evidence identical. */
export async function runVisualStructured(request: VisualRequest, signal?: AbortSignal): Promise<unknown> {
    if (!Array.isArray(request.images) || request.images.length < 1 || request.images.length > 3 || request.images.some(image => {
        if (typeof image !== "string") return true;
        const match = /^data:image\/(jpeg|png|webp);base64,([a-z0-9+/]+={0,2})$/i.exec(image);
        return !match || match[2].length % 4 !== 0 || Buffer.byteLength(match[2], "base64") > 4 * 1024 * 1024;
    })) throw new Error("Photo review needs one to three bounded inline listing images.");
    const body = {
        model: TEXT_MODEL, service_tier: "default", ...(TEXT_MODEL === "gpt-5.4-mini" ? {} : { prompt_cache_options: { mode: "explicit", ttl: "30m" } }),
        store: false, max_output_tokens: 1600, reasoning: { effort: "none" },
        metadata: { app_step: "Review listing photos" }, instructions: request.instructions,
        input: [{ role: "user", content: [{ type: "input_text", text: request.prompt },
            ...request.images.map(image => ({ type: "input_image", image_url: image, detail: "high" }))] }],
        text: { format: { type: "json_schema", name: request.schemaName, strict: true, schema: request.schema } },
    };
    return runStructured(body, "card-listing-photo-review:v1", "Review listing photos", "Listing photo review", signal);
}

/** Only this bounded, publicly sourced listing shape may use the shared namespace.
 * User criteria, prices, destinations, chat and accounting context are never in its body. */
export function publicListingAnalysisBody(request: VisualRequest): Record<string, unknown> {
    let prompt: any;
    try { prompt = JSON.parse(request.prompt); } catch { throw new Error("Invalid public listing evidence."); }
    const keys = ["listingId", "sourceFingerprint", "listingTitle", "itemSpecifics", "sellerCondition", "conditionNotes", "photoOrder", "analysisMode"];
    if (!prompt || typeof prompt !== "object" || Array.isArray(prompt) || Object.keys(prompt).some(key => !keys.includes(key)) ||
        !/^v1\|\d{9,15}\|0$/.test(prompt.listingId) || !/^[a-f0-9]{64}$/.test(prompt.sourceFingerprint) ||
        typeof prompt.listingTitle !== "string" || prompt.listingTitle.length > 500 ||
        !["initial", "deep"].includes(prompt.analysisMode) || request.schemaName !== "listing_condition_reading_v3" ||
        !prompt.itemSpecifics || typeof prompt.itemSpecifics !== "object" || Array.isArray(prompt.itemSpecifics) ||
        Object.entries(prompt.itemSpecifics).length > 60 || Object.entries(prompt.itemSpecifics).some(([key, value]) => key.length > 100 || typeof value !== "string" || value.length > 300) ||
        typeof prompt.sellerCondition !== "string" || prompt.sellerCondition.length > 300 ||
        !Array.isArray(prompt.conditionNotes) || prompt.conditionNotes.length > 20 || prompt.conditionNotes.some((note: unknown) => typeof note !== "string" || note.length > 300) ||
        !Array.isArray(prompt.photoOrder) || !Array.isArray(request.images) || prompt.photoOrder.length !== request.images.length ||
        prompt.photoOrder.some((index: unknown, n: number) => index !== n + 1)) throw new Error("Invalid public listing evidence.");
    let imageBytes = 0;
    if (!request.images.length || request.images.length > (prompt.analysisMode === "deep" ? 24 : 6) || request.images.some(image => {
        const match = typeof image === "string" && /^data:image\/(jpeg|png|webp);base64,([a-z0-9+/]+={0,2})$/i.exec(image);
        if (!match || match[2].length % 4 !== 0) return true;
        const bytes = Buffer.byteLength(match[2], "base64"); imageBytes += bytes;
        return bytes > 4 * 1024 * 1024 || imageBytes > 20 * 1024 * 1024;
    })) throw new Error("Public listing photos exceed the bounded review payload.");
    // Rebuild in fixed order so incidental object insertion order cannot buy a duplicate analysis.
    const publicPrompt = { listingId: prompt.listingId, sourceFingerprint: prompt.sourceFingerprint, listingTitle: prompt.listingTitle,
        itemSpecifics: Object.fromEntries(Object.entries(prompt.itemSpecifics).sort(([a], [b]) => a.localeCompare(b))),
        sellerCondition: prompt.sellerCondition, conditionNotes: prompt.conditionNotes, photoOrder: prompt.photoOrder, analysisMode: prompt.analysisMode };
    return {
        model: TEXT_MODEL, service_tier: "default", ...(TEXT_MODEL === "gpt-5.4-mini" ? {} : { prompt_cache_options: { mode: "explicit", ttl: "30m" } }),
        store: false, max_output_tokens: prompt.analysisMode === "deep" ? 4800 : 3000, reasoning: { effort: "none" },
        metadata: { app_step: "Review listing condition" }, instructions: request.instructions,
        input: [{ role: "user", content: [{ type: "input_text", text: JSON.stringify(publicPrompt) },
            ...request.images.map(image => ({ type: "input_image", image_url: image, detail: "high" }))] }],
        text: { format: { type: "json_schema", name: request.schemaName, strict: true, schema: request.schema } },
    };
}

export async function runPublicListingAnalysis(request: VisualRequest, signal?: AbortSignal): Promise<unknown> {
    return runStructured(publicListingAnalysisBody(request), "public-listing-analysis:v1", "Review listing condition", "Listing analysis", signal, publicListingDispatch);
}

async function runStructured(body: Record<string, unknown>, prefix: string, step: string, label: string, signal?: AbortSignal, dispatch = sqlAiDispatch): Promise<unknown> {
    const serialized = JSON.stringify(body);
    const hash = createHash("sha256").update(serialized).digest("hex");
    const key = `${prefix}:${hash}`;
    signal?.throwIfAborted();
    const answer = await shared(key, async active => {
        const saved = await readCache<{ version: number; output: unknown }>(key, Infinity);
        if (saved !== null) {
            if (saved.version !== 1 || !Object.hasOwn(saved, "output")) throw new StorageUnavailableError(`Saved ${label.toLowerCase()} is invalid; it was retained.`);
            return saved.output;
        }
        active.throwIfAborted();
        requireLiveProvider("OPENAI");
        creditGate.check();
        const apiKey = process.env.OPENAI_API_KEY?.trim();
        if (!apiKey) throw new Error(`OpenAI is not configured for ${label.toLowerCase()}.`);
        let reservation: Awaited<ReturnType<typeof aiSpending.reserve>> = null;
        const response = await withStructuredAiSlot(() => withAiDispatchSignal(active, () => dispatch(body, async beforeSend => {
            reservation = await aiSpending.reserve(body, getBudgetContext());
            active.throwIfAborted();
            await beforeSend();
            active.throwIfAborted();
            // Once accepted, finish saving the paid answer even if the browser stops.
            return fetch("https://api.openai.com/v1/responses", { method: "POST", redirect: "error",
                headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
                body: serialized, signal: AbortSignal.timeout(90_000) });
        }, active, async (reply, result) => {
            await withAcceptedAiResponse(() => aiSpending.settle(reservation, result))
                .catch(() => console.error("AI spending reconciliation retained its reservation."));
            // Diagnostics are append-only; the spending ledger remains authoritative.
            const at = new Date().toISOString(), file = path.join(DATA_DIR, "ai-usage", `${at.slice(0, 10)}.ndjson`);
            try {
                await appendEvidence(file, JSON.stringify({ ...getBudgetContext(), at, step, model: TEXT_MODEL,
                    inputHash: hash, status: reply.status, usage: result?.usage ?? null }) + "\n");
            } catch { console.error("AI usage diagnostics could not be recorded; the spending ledger was retained."); }
        })), active);
        const result: any = await response.json();
        creditGate.reject(result);
        if (!response.ok) throw new Error(`${label} provider returned HTTP ${response.status}.`);
        if (result?.status !== "completed" || !Array.isArray(result.output)) throw new Error(`${label} did not complete.`);
        const content = result.output.flatMap((item: any) => Array.isArray(item?.content) ? item.content : []);
        if (content.some((part: any) => part?.type === "refusal")) {
            await writeCache(key, { version: 1, output: null });
            throw new Error(`${label} was refused.`);
        }
        const output = content.filter((part: any) => part?.type === "output_text").map((part: any) => part.text).join("");
        let parsed: unknown;
        try { parsed = JSON.parse(output); } catch {
            await writeCache(key, { version: 1, output: null });
            throw new Error(`${label} returned incomplete JSON.`);
        }
        // Cache before semantic validation: an invalid paid answer must not be bought again.
        await writeCache(key, { version: 1, output: parsed });
        return parsed;
    }, signal);
    signal?.throwIfAborted();
    return answer;
}
