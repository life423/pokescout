import type { ShippingZip } from "../../shared/shipping-zip.ts";
import type { ListedCard } from "../../shared/movers/types.ts";
import type { CardPrices, CardValue, ValueTarget, DailyPrice, DailyVolume } from "../../shared/market-value.ts";
import type { MintLook, MintProgress } from "../../shared/mint-check.ts";
import type { PhotoGradeResult, PhotoGradeAllowance, PhotoGradeCorrection } from "../../shared/photo-grade.ts";
export type { PhotoGradeResult, PhotoGradeAllowance, PhotoGradeCorrection };
import type { SniperJob, SniperMode, SniperQuote } from "../../shared/sniper.ts";
import type { BuyerAccount, BuyerEnvironment } from "../../shared/ebay-connection.ts";
import { noteServerPage } from "./update.ts";
export interface AccountState {
    isAdmin?: boolean;
    /** Flip a card is on for this account. */
    flips?: boolean;
    signInRequired: boolean; available: boolean;
    account: { email: string; name: string | null; picture?: string | null } | null;
    searches: { freeToday: boolean; paid: number; nextFreeAt: string; unlimited: boolean } | null;
}
export function fetchAccount(signal?: AbortSignal): Promise<AccountState> {
    return request("/api/account", { signal, cache: "no-store" });
}
export function signOut(): Promise<AccountState> {
    return request("/api/account/sign-out", { method: "POST" });
}

export function fetchShippingDestination(signal?: AbortSignal) {
    return request<ShippingZip>("/api/shipping-destination", { signal, cache: "no-store" });
}
export function saveShippingDestination(zip: string) {
    return request<{ zip: string }>("/api/shipping-destination", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ zip }) });
}

export function fetchAuctionJobs(signal?: AbortSignal, includeSandbox = false): Promise<{ jobs: SniperJob[] }> {
    return request(includeSandbox ? "/api/sniper" : "/api/sniper?mode=reminder", { signal });
}
export function fetchBuyerAccount(signal?: AbortSignal, environment: BuyerEnvironment = "production"): Promise<BuyerAccount> {
    return request(`/api/ebay/connection?environment=${environment}`, { signal });
}
export function startBuyerConnection(environment: BuyerEnvironment): Promise<{ authorizationUrl: string }> {
    return request("/api/ebay/connection/start", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ environment }),
    });
}
export function disconnectBuyerAccount(environment: BuyerEnvironment = "production"): Promise<BuyerAccount> {
    return request(`/api/ebay/connection/disconnect?environment=${environment}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ environment }),
    });
}
export function previewSnipe(url: string, mode: SniperMode, signal?: AbortSignal): Promise<{ quote: SniperQuote }> {
    return request("/api/sniper/preview", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url, mode }), signal,
    });
}
export function armSnipe(quote: SniperQuote, mode: SniperMode, maxBid: number, leadSeconds?: number): Promise<{ job: SniperJob }> {
    return request("/api/sniper", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: quote.url, mode, maxBid, leadSeconds, title: quote.title, endTime: quote.endTime, shipping: quote.shipping, buyerConnectionId: quote.buyerConnectionId }),
    });
}
export function cancelSnipe(id: string): Promise<{ job: SniperJob }> {
    return request(`/api/sniper/${encodeURIComponent(id)}`, { method: "DELETE" });
}
/** What a finished search's AI work cost, from the server's spending ledger, and how many eBay calls it used. */
export async function fetchSearchCost(searchId: string, signal?: AbortSignal): Promise<{ costUsd: number; ebayCalls: number | null }> {
    const body = await request<{ costUsd: number; ebayCalls?: number | null }>("/api/card-search/cost", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ searchId }), signal, cache: "no-store" });
    return { costUsd: body.costUsd, ebayCalls: typeof body.ebayCalls === "number" && Number.isFinite(body.ebayCalls) ? body.ebayCalls : null };
}
export class ApiRequestError extends Error {
    constructor(message: string, readonly code?: string) { super(message); }
}

/** Azure answered instead of the app, or nothing did: usually an update replacing the app for a few seconds. */
class AppUnreachable extends ApiRequestError {}
const UPDATE_WAITS_MS = [1_000, 2_000, 4_000, 8_000, 8_000];
/** Repeats a lookup that an app update cut off. Only for reads that are safe to send twice. */
async function throughUpdates<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    for (const wait of UPDATE_WAITS_MS) {
        try { return await read(); }
        catch (error) { if (signal?.aborted || !(error instanceof AppUnreachable)) throw error; }
        await new Promise(resolve => setTimeout(resolve, wait));
        signal?.throwIfAborted();
    }
    return read();
}
/** The app's own words for a refused request. An error page that isn't the app's JSON came from Azure. */
async function refusal(response: Response, signal?: AbortSignal | null): Promise<ApiRequestError> {
    const body = await response.json().catch(() => { signal?.throwIfAborted(); return null; });
    if (body?.error) return new ApiRequestError(body.error, body.code);
    if (response.status === 401) return new ApiRequestError("Your sign-in is being renewed. Try again in a moment.", body?.code);
    if ([502, 503, 504].includes(response.status)) return new AppUnreachable("The app is being updated. Try again in a minute.", body?.code);
    return new ApiRequestError(`Request failed (${response.status})`, body?.code);
}

async function reach(url: string, init?: RequestInit): Promise<Response> {
    try {
        const headers = new Headers(init?.headers);
        headers.set("X-Pokemon-Flipper", "1");
        const response = await fetch(url, { ...init, headers });
        noteServerPage(response);
        return response;
    } catch (error) {
        if (init?.signal?.aborted) throw error;
        throw new AppUnreachable("The app connection was interrupted. Reconnect to continue.");
    }
}

export async function request<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await reach(url, init);
    if (!response.ok) throw await refusal(response, init?.signal);
    return await response.json().catch(() => {
        init?.signal?.throwIfAborted();
        return null;
    }) as T;
}

const LINES = "application/x-ndjson";
const inLines = (response: Response) => Boolean(response.body && response.headers.get("content-type")?.includes(LINES));
/** The JSON lines of a streamed answer, in the groups they arrive in. */
async function* readGroups<T>(response: Response): AsyncGenerator<T[]> {
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    try {
        while (true) {
            const chunk = await reader.read(), lines = (buffer += chunk.value ?? "").split("\n");
            buffer = chunk.done ? "" : lines.pop()!;
            yield lines.filter(line => line.trim()).map(line => JSON.parse(line) as T);
            if (chunk.done) return;
        }
    } finally { reader.releaseLock(); }
}
async function* readLines<T>(response: Response): AsyncGenerator<T> {
    for await (const group of readGroups<T>(response)) yield* group;
}
/** A request answered line by line. An answer that comes whole is one line. */
export async function* requestLines<T>(url: string, init: RequestInit): AsyncGenerator<T> {
    const headers = new Headers(init.headers);
    headers.set("Accept", LINES);
    const response = await reach(url, { ...init, headers });
    if (!response.ok) throw await refusal(response, init.signal);
    if (inLines(response)) yield* readLines<T>(response); else yield await response.json() as T;
}

/** A private image under /api, which needs the app's marker header. */
export async function fetchImage(url: string, signal?: AbortSignal): Promise<Blob> {
    const response = await reach(url, { signal });
    if (!response.ok) throw new ApiRequestError(`Request failed (${response.status})`);
    return response.blob();
}

/** Grade one card from the user's own photos: a front, an optional back and close-ups. The photos are kept as training data. */
export interface GradePhotos { front: string; back: string; notes?: string | null; closeUps?: string[]; capture?: import("../../shared/scanner/capture-bundle.ts").CaptureHint[] }
export function gradeCardPhotos(photos: GradePhotos, signal?: AbortSignal): Promise<PhotoGradeResult> {
    return request("/api/photo-grade", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ photos }), signal, cache: "no-store" });
}
/** The closer look at a card that could be mint. Every step sends the photos the grade came from, because the server keeps none in reach of this page. */
const mintStep = <T>(id: string, step: string, body: object, signal?: AbortSignal) => request<T>(`/api/photo-grade/${encodeURIComponent(id)}/${step}`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal, cache: "no-store" });
export const fetchMintLooks = (id: string, photos: GradePhotos, signal?: AbortSignal) => mintStep<{ looks: MintLook[] }>(id, "looks", { photos }, signal);
export const sendMintNote = (id: string, photos: GradePhotos, note: string, about: MintLook | null, signal?: AbortSignal) => mintStep<{ looks: MintLook[] }>(id, "note", { photos, note, about }, signal);
export const takeFinalMintLook = (id: string, photos: GradePhotos, looks: readonly MintLook[], progress: MintProgress, signal?: AbortSignal) => mintStep<PhotoGradeResult>(id, "final", { photos, looks, progress }, signal);
export function fetchPhotoGradeAllowance(signal?: AbortSignal): Promise<PhotoGradeAllowance> {
    return request("/api/photo-grade/allowance", { signal, cache: "no-store" });
}
export function savePhotoGradeCorrection(id: string, correction: PhotoGradeCorrection): Promise<{ saved: true }> {
    return request(`/api/photo-grade/${encodeURIComponent(id)}/correction`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(correction) });
}

export type { CardPrices, CardValue, ValueTarget, DailyPrice, DailyVolume };
export interface PrintingOption { catalogId: string; name: string; number: string; set: string; finish: "holo" | "reverse-holo" | "non-holo"; firstEdition: boolean; edition: "unlimited" | "first-edition" | "shadowless" | null; image: string | null;
    /** Set when the choice came before its picture: still on its way, or there turned out to be none. */
    photo?: "waiting" | "none" }
/** Printing choices. `onFound` gets them first, and again as each late picture comes in; the promise settles with every picture. */
function findPrintings<T extends { options: PrintingOption[] }>(url: string, body: unknown, signal?: AbortSignal, onFound?: (found: T) => void): Promise<T> {
    return throughUpdates(() => readPrintings<T>(url, body, signal, onFound), signal);
}
async function readPrintings<T extends { options: PrintingOption[] }>(url: string, body: unknown, signal?: AbortSignal, onFound?: (found: T) => void): Promise<T> {
    const response = await reach(url, { method: "POST", headers: { "Content-Type": "application/json", ...onFound && { Accept: LINES } },
        body: JSON.stringify(body), signal, cache: "no-store" });
    if (!response.ok) throw await refusal(response, signal);
    if (!inLines(response)) return response.json();
    let found: T | undefined;
    const place = (index: number, image: string | null) => { found = { ...found!, options: found!.options.map((option, at) => at === index ? { ...option, image, photo: image ? undefined : "none" } : option) }; };
    try {
        for await (const events of readGroups<{ found?: T; index: number; image: string | null }>(response)) {
            for (const event of events) {
                if (event.found) found = event.found;
                else if (found) place(event.index, event.image);
            }
            if (found && !signal?.aborted) onFound?.(found);
        }
    } catch (error) {
        if (signal?.aborted) throw error;
    }
    if (!found) throw new AppUnreachable("The answer was interrupted. Try again.");
    // A picture that never came is not worth asking for the card again.
    found.options.forEach((option, index) => { if (option.photo === "waiting") place(index, null); });
    return found;
}
export function fetchCardValue(input: { catalogId: string; finish?: string; firstEdition?: boolean; target: ValueTarget; /** Adds it to the person's history. */ remember?: boolean; /** Reads the next older sales first. */ older?: boolean; /** Buys no sales (CardValue.salesWaiting). */ salesLater?: boolean }, signal?: AbortSignal, onPrimary?: (value: CardValue) => void): Promise<CardValue> {
    return throughUpdates(() => readCardValue(input, signal, onPrimary), signal);
}
async function readCardValue(input: { catalogId: string; finish?: string; firstEdition?: boolean; target: ValueTarget; /** Adds it to the person's history. */ remember?: boolean; /** Reads the next older sales first. */ older?: boolean; /** Buys no sales (CardValue.salesWaiting). */ salesLater?: boolean }, signal?: AbortSignal, onPrimary?: (value: CardValue) => void): Promise<CardValue> {
    const response = await reach("/api/value", { method: "POST", headers: { "Content-Type": "application/json", Accept: LINES },
        body: JSON.stringify(input), signal, cache: "no-store" });
    if (!response.ok) throw await refusal(response, signal);
    if (!inLines(response)) return response.json();
    let primary: CardValue | undefined;
    try {
        for await (const event of readLines<{ value?: CardValue; sold?: CardValue["sold"]; pokescout?: CardValue["pokescout"]; tcgplayer?: CardValue["tcgplayer"] }>(response)) {
            // A second value replaces the first: the server read older sales in between.
            if (event.value) { primary = event.value; onPrimary?.(primary); }
            else if (primary && Array.isArray(event.sold)) return { ...primary, sold: event.sold, ...event.pokescout !== undefined && { pokescout: event.pokescout }, ...event.tcgplayer && { tcgplayer: event.tcgplayer } };
        }
    } catch (error) {
        if (signal?.aborted) throw error;
        if (!primary) throw new AppUnreachable("The value response was interrupted. Try again.");
    }
    if (primary) return primary;
    throw new AppUnreachable("The value response was interrupted. Try again.");
}
export function fetchPrintingOptions(card: { name: string; number?: string | null; set?: string | null }, signal?: AbortSignal, onFound?: (found: { options: PrintingOption[] }) => void): Promise<{ options: PrintingOption[] }> {
    return findPrintings("/api/value/printings", card, signal, onFound);
}
/** Free text read the way Find a card reads it: the printings it could be, and a grade or condition if one was typed. */
export interface CardFind { input: string; options: PrintingOption[]; target: ValueTarget | null; notes: string[]; truncated: boolean }
/** `card`: the exact printing Movers listed, looked up by its id instead of reading the text. */
export function findCardForValue(input: string, signal?: AbortSignal, card?: ListedCard, onFound?: (found: CardFind) => void): Promise<CardFind> {
    return findPrintings("/api/value/find", { input, card }, signal, onFound);
}
export function fetchCardPrices(input: { catalogId: string; finish?: string; firstEdition?: boolean; photo?: boolean }, signal?: AbortSignal): Promise<CardPrices> {
    return throughUpdates(() => request(`/api/value/prices?${new URLSearchParams({ catalogId: input.catalogId, ...input.finish && { finish: input.finish }, firstEdition: String(input.firstEdition ?? false), ...input.photo === false && { photo: "no" } })}`, { signal, cache: "no-store" }), signal);
}
export function fetchConditionHistory(catalogId: string, finish: string, condition: string, days: number, signal?: AbortSignal, firstEdition = false): Promise<{ days: DailyPrice[] }> {
    return request(`/api/value/history?${new URLSearchParams({ catalogId, finish, condition, days: String(days), firstEdition: String(firstEdition) })}`, { signal, cache: "no-store" });
}
export function fetchSaleVolume(catalogId: string, finish: string, graded: boolean, days: number, signal?: AbortSignal, firstEdition = false): Promise<{ days: DailyVolume[] }> {
    return request(`/api/value/volume?${new URLSearchParams({ catalogId, finish, graded: String(graded), days: String(days), firstEdition: String(firstEdition) })}`, { signal, cache: "no-store" });
}
export interface CardScanResult {
    reading: { name: string; number: string | null; set: string | null; finish: PrintingOption["finish"] | null; firstEdition: boolean; shadowless: boolean | null;
        slab: { grader: string; grade: string | null } | null; condition: "NM" | "LP" | "MP" | "HP" | "DMG" | null };
    id: string; options: PrintingOption[]; target: ValueTarget | null;
    /** No match is in the set the photo showed, so nothing opens until the collector picks. */
    otherSet?: true;
}
/** An editable fallback when the scan read a title but found no printing. */
export function scanSearchText({ reading, target }: CardScanResult) {
    return [reading.name.replace(/[‘’ʼ]/g, "'"), reading.number, reading.set,
        reading.firstEdition && "1st Edition", reading.shadowless && !reading.firstEdition && "Shadowless",
        target?.kind === "graded" && `${target.grader} ${target.grade}`].filter(Boolean).join(" ");
}

/** One front photo: what the card is, the printings that fit, and the condition or slab grade to open on. */
export function saveScanChoice(id: string, index: number) {
    return request("/api/value/scan/choice", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, index }), cache: "no-store" });
}
export function scanCardForValue(photo: string, signal?: AbortSignal, onFound?: (found: CardScanResult) => void): Promise<CardScanResult> {
    return readPrintings("/api/value/scan", { photo }, signal, onFound);
}
