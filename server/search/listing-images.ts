import { requireLiveProvider } from "../lib/saved-provider-evidence.ts";

export const LISTING_PHOTO_LIMIT = 3;
export const LISTING_PHOTO_MAX_BYTES = 4 * 1024 * 1024;
export interface ListingImage { url: string; dataUrl: string }
export class ListingImageError extends Error {}

/** Only seller photos from eBay's public image CDN can enter this loader. */
export function safeListingImageUrl(value: string): string | null {
    if (typeof value !== "string" || value.length > 2048) return null;
    try {
        const url = new URL(value);
        return url.protocol === "https:" && !url.username && !url.password && !url.port &&
            (url.hostname === "i.ebayimg.com" || url.hostname.endsWith(".ebayimg.com")) ? url.href : null;
    } catch { return null; }
}

function detectedType(bytes: Buffer): string | null {
    if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return "image/png";
    if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
    if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
    return null;
}

/** No redirects, mutable provider URLs or unbounded downloads reach paid AI. */
export async function loadListingImages(urls: string[], signal?: AbortSignal,
    { fetch: request = (...args) => globalThis.fetch(...args) }: { fetch?: typeof fetch } = {}): Promise<ListingImage[]> {
    signal?.throwIfAborted();
    if (!Array.isArray(urls) || !urls.length || urls.length > LISTING_PHOTO_LIMIT)
        throw new ListingImageError("Choose one to three listing photos for review.");
    const safe = urls.map(safeListingImageUrl);
    if (safe.some(url => url === null)) throw new ListingImageError("A listing photo is not hosted on the supported eBay image service.");
    const result: ListingImage[] = [];
    const overall = AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]);
    for (const url of safe as string[]) {
        overall.throwIfAborted();
        requireLiveProvider("EBAY");
        const active = AbortSignal.any([overall, AbortSignal.timeout(12_000)]);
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
        result.push({ url, dataUrl: `data:${mime};base64,${image.toString("base64")}` });
    }
    overall.throwIfAborted();
    return result;
}
