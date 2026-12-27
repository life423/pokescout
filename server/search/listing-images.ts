import { requireLivePhotos } from "../lib/saved-provider-evidence.ts";
import { createSharedWork } from "../lib/shared-work.ts";
import { createHash } from "node:crypto";

export const LISTING_PHOTO_LIMIT = 3;
/** Defensive input ceiling; full review is normally limited by the byte budget. */
export const FULL_LISTING_PHOTO_LIMIT = 100;
export const LISTING_PHOTO_MAX_BYTES = 4 * 1024 * 1024;
export interface ListingImage { url: string; dataUrl: string }
export interface ListingImageBatch extends Array<ListingImage> {
    audit?: { attempted: number; failed: number; omitted: number; duplicates: { url: string; duplicateOf: string }[] };
}
export class ListingImageError extends Error {}
const sharedImages = createSharedWork();
interface CachedImage { savedAt: number; bytes: number; image: ListingImage; keys: string[] }
const memoryImages = new Map<string, CachedImage>();
let memoryBytes = 0;
const MAX_MEMORY_BYTES = 64 * 1024 * 1024;
const IMAGE_MAX_AGE_MS = 5 * 60_000;

function forgetImage(entry: CachedImage): void {
    let removed = false;
    for (const key of entry.keys) if (memoryImages.get(key) === entry) {
        memoryImages.delete(key); removed = true;
    }
    if (removed) memoryBytes -= entry.bytes;
}

/** Only seller photos from eBay's public image CDN can enter this loader. */
export function safeListingImageUrl(value: string): string | null {
    if (typeof value !== "string" || value.length > 2048) return null;
    try {
        const url = new URL(value);
        return url.protocol === "https:" && !url.username && !url.password && !url.port &&
            (url.hostname === "i.ebayimg.com" || url.hostname.endsWith(".ebayimg.com")) ? url.href : null;
    } catch { return null; }
}

/** Previous raw review size, retained only to validate already saved photo evidence. */
export const REVIEW_PHOTO_RENDITION = 1000;
/** eBay's width for the first look (identity triage) at a raw copy. */
export const TRIAGE_PHOTO_RENDITION = 500;

/** The same eBay image at a smaller standard width, never a new image. */
export function sizedListingImageUrl(value: string, width: number): string | null {
    const safe = safeListingImageUrl(value);
    if (!safe || !Number.isInteger(width) || width < 1 || width >= 1600) return null;
    const url = new URL(safe);
    const rendition = /^\/images\/g\/([^/]+)\/s-l(\d+)\.(jpe?g|png|webp)$/i.exec(url.pathname);
    if (!rendition || Number(rendition[2]) === width || url.search || url.hash) return null;
    url.pathname = `/images/g/${rendition[1]}/s-l${width}.${rendition[3]}`;
    return url.href;
}

/** A bounded probe of another rendition of the same eBay image, never a new image. */
export function largerListingImageUrl(value: string): string | null {
    const safe = safeListingImageUrl(value);
    if (!safe) return null;
    const url = new URL(safe);
    const rendition = /^\/images\/g\/([^/]+)\/s-l(\d+)\.(jpe?g|png|webp)$/i.exec(url.pathname);
    if (!rendition || Number(rendition[2]) >= 1600 || url.search || url.hash) return null;
    url.pathname = `/images/g/${rendition[1]}/s-l1600.${rendition[3]}`;
    return url.href;
}

function detectedType(bytes: Buffer): string | null {
    if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
    if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
    if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
    return null;
}

/** No redirects, mutable provider URLs or unbounded downloads reach paid AI. */
export async function loadListingImages(urls: string[], signal?: AbortSignal,
    { fetch: providedFetch, maxImages = LISTING_PHOTO_LIMIT, tolerateFailures = false, maxTotalBytes = 20 * 1024 * 1024, evidenceVersion, rendition }:
    { fetch?: typeof fetch; maxImages?: number; tolerateFailures?: boolean; maxTotalBytes?: number; evidenceVersion?: string;
        /** A smaller standard eBay width to read instead of the largest; falls back to the listed URL. */ rendition?: number } = {}): Promise<ListingImageBatch> {
    signal?.throwIfAborted();
    if (evidenceVersion !== undefined && !/^[a-f0-9]{64}$/.test(evidenceVersion) ||
        !Number.isInteger(maxImages) || maxImages < 1 || maxImages > FULL_LISTING_PHOTO_LIMIT || !Number.isSafeInteger(maxTotalBytes) || maxTotalBytes < 1 || maxTotalBytes > 20 * 1024 * 1024 ||
        !Array.isArray(urls) || !urls.length || urls.length > maxImages)
        throw new ListingImageError("Choose a bounded set of listing photos for review.");
    const safe = urls.map(safeListingImageUrl);
    if (safe.some(url => url === null)) throw new ListingImageError("A listing photo is not hosted on the supported eBay image service.");
    const request = providedFetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
    const overall = AbortSignal.any([AbortSignal.timeout(maxImages > 6 ? 60_000 : 30_000), ...(signal ? [signal] : [])]);
    async function download(url: string, waiting: AbortSignal): Promise<ListingImage> {
        await requireLivePhotos();
        waiting.throwIfAborted();
        const active = AbortSignal.any([waiting, AbortSignal.timeout(12_000)]);
        let response: Response;
        try { response = await request(url, { method: "GET", redirect: "error", signal: active, headers: { Accept: "image/jpeg,image/png,image/webp" } }); }
        catch (cause) { active.throwIfAborted(); throw new ListingImageError("A listing photo could not be downloaded.", { cause }); }
        const mime = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
        const size = response.headers.get("content-length");
        if (!response.ok || response.redirected || !response.body || !mime || !["image/jpeg", "image/png", "image/webp"].includes(mime) ||
            size !== null && (!/^\d+$/.test(size) || Number(size) > LISTING_PHOTO_MAX_BYTES)) {
            await response.body?.cancel().catch(() => {});
            throw new ListingImageError("A listing photo has an unsupported format or is too large.");
        }
        const reader = response.body.getReader();
        const chunks: Uint8Array[] = [];
        let bytes = 0, complete = false;
        const abort = () => { void reader.cancel(active.reason).catch(() => {}); };
        active.addEventListener("abort", abort, { once: true });
        try {
            active.throwIfAborted();
            while (true) {
                const part = await reader.read();
                active.throwIfAborted();
                if (part.done) { complete = true; break; }
                bytes += part.value.byteLength;
                if (bytes > LISTING_PHOTO_MAX_BYTES) throw new ListingImageError("A listing photo exceeds the review size limit.");
                chunks.push(part.value);
            }
        } finally {
            active.removeEventListener("abort", abort);
            if (!complete) await reader.cancel().catch(() => {});
            reader.releaseLock();
        }
        const image = Buffer.concat(chunks, bytes);
        if (detectedType(image) !== mime) throw new ListingImageError("A listing photo does not contain a supported image.");
        return { url, dataUrl: `data:${mime};base64,${image.toString("base64")}` };
    }
    async function downloadBest(url: string, waiting: AbortSignal): Promise<ListingImage> {
        const larger = rendition ? sizedListingImageUrl(url, rendition) : largerListingImageUrl(url);
        if (larger) {
            try { return await download(larger, waiting); }
            catch (error) {
                waiting.throwIfAborted();
                // Do not disguise denied provider access or an invalid source.
                // A missing/oversized rendition falls back to the exact API URL.
                if (!(error instanceof ListingImageError || error instanceof Error && error.name === "TimeoutError")) throw error;
            }
        }
        return download(url, waiting);
    }
    async function read(url: string): Promise<ListingImage> {
        overall.throwIfAborted();
        // Test/custom transports do not enter shared production memory.
        if (providedFetch) return downloadBest(url, overall);
        const cacheKey = `${evidenceVersion ?? "image"}:${rendition ? `s-l${rendition}:` : ""}${url}`;
        return sharedImages(cacheKey, async active => {
            const larger = rendition ? sizedListingImageUrl(url, rendition) : largerListingImageUrl(url);
            // A previous successful direct full-size read is also usable for
            // its known thumbnail rendition. Only validated entries qualify.
            const lookup = larger ? [`${evidenceVersion ?? "image"}:${larger}`, cacheKey] : [cacheKey];
            for (const key of lookup) {
                const saved = memoryImages.get(key);
                if (saved && Date.now() - saved.savedAt < IMAGE_MAX_AGE_MS) return saved.image;
                if (saved) forgetImage(saved);
            }
            const image = await downloadBest(url, active);
            const bytes = Buffer.byteLength(image.dataUrl);
            // Receipts retain the actual validated URL, which may be larger
            // than the requested rendition. Both exact URLs share one entry;
            // an unavailable larger rendition never receives a fallback alias.
            const keys = [...new Set([cacheKey, `${evidenceVersion ?? "image"}:${image.url}`])];
            for (const previous of new Set(keys.map(key => memoryImages.get(key)))) if (previous) forgetImage(previous);
            while (memoryBytes + bytes > MAX_MEMORY_BYTES && memoryImages.size) {
                forgetImage(memoryImages.values().next().value!);
            }
            const entry = { savedAt: Date.now(), bytes, image, keys };
            for (const key of keys) memoryImages.set(key, entry);
            memoryBytes += bytes;
            return image;
        }, overall);
    }
    const result: ListingImageBatch = [];
    result.audit = { attempted: 0, failed: 0, omitted: 0, duplicates: [] };
    const hashes = new Map<string, string>();
    let total = 0;
    // Retain at most the payload plus one three-image download batch. Loading
    // an entire large gallery into an unbounded intermediate array is unnecessary.
    for (let offset = 0; offset < safe.length; offset += 3) {
        overall.throwIfAborted();
        const batch = await Promise.all(safe.slice(offset, offset + 3).map(async url => {
            result.audit!.attempted++;
            try {
                try { return await read(url!); }
                catch (error) {
                    overall.throwIfAborted();
                    // One bounded retry for transient network/timeout failures.
                    // Invalid formats, byte limits and denied access are not retried.
                    if (!(error instanceof ListingImageError && error.cause || error instanceof Error && error.name === "TimeoutError")) throw error;
                    return await read(url!);
                }
            }
            catch (error) {
                signal?.throwIfAborted();
                if (!tolerateFailures || !(error instanceof ListingImageError || error instanceof Error && error.name === "TimeoutError")) throw error;
                result.audit!.failed++;
                return null;
            }
        }));
        for (const image of batch) {
            if (!image) continue;
            const bytes = Buffer.from(image.dataUrl.split(",", 2)[1], "base64");
            const hash = createHash("sha256").update(bytes).digest("hex"), duplicateOf = hashes.get(hash);
            if (duplicateOf) { result.audit.duplicates.push({ url: image.url, duplicateOf }); continue; }
            hashes.set(hash, image.url);
            if (total + bytes.length > maxTotalBytes) { result.audit.omitted++; continue; }
            total += bytes.length; result.push(image);
        }
    }
    overall.throwIfAborted();
    return result;
}
