import { normalizedPhoto } from "../../shared/listing-evidence.ts";

/** Seller order is stable; equivalent eBay renditions keep the largest supplied source. */
export function sellerImageUrls(values: readonly (string | undefined)[]): string[] {
    const photos = new Map<string, string>();
    const size = (url: string) => Number(new URL(url).pathname.match(/\/s-l(\d+)(?=\.)/)?.[1] ?? 0);
    for (const value of values) {
        if (!value || value.length > 2048) continue;
        let url: URL;
        try { url = new URL(value); } catch { continue; }
        if (url.protocol !== "https:" || url.username || url.password || url.port ||
            !(url.hostname === "i.ebayimg.com" || url.hostname.endsWith(".ebayimg.com"))) continue;
        const key = normalizedPhoto(url.href), previous = photos.get(key);
        if (!previous || size(url.href) > size(previous)) photos.set(key, url.href);
    }
    return [...photos.values()];
}
