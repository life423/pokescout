// eBay search thumbnails and full listing photos can use different sizes
// of the same image. Other providers' URLs retain their own identity.
export function normalizedPhoto(url: string): string {
    try {
        const parsed = new URL(url);
        if (parsed.hostname === "i.ebayimg.com" || parsed.hostname.endsWith(".ebayimg.com")) {
            // Renditions share the case-sensitive image identifier. Only known
            // CDN rendition paths may discard extension/query/hostname changes.
            // Unknown paths keep their full identity (queries can select content).
            const image = /^\/images\/g\/([^/]+)\/s-l\d+\.(?:jpe?g|png|webp)$/i.exec(parsed.pathname) ??
                /^\/z\/([^/]+)\/\$_\d+\.(?:jpe?g|png|webp)$/i.exec(parsed.pathname);
            if (image) return `ebay-image:${image[1]}`;
        }
    } catch { /* Compare malformed URLs literally; never fetch client-supplied URLs. */ }
    return url;
}

export function photoEvidenceKey(images: readonly string[]): string {
    return JSON.stringify([...new Set(images.map(normalizedPhoto))]);
}

// A legacy full-details cache has no search snapshot. Search may show only
// a subset, but its lead photo and every supplied photo must still agree.
export function searchPhotosFitDetails(expected: readonly string[], details: readonly string[]): boolean {
    const wanted = [...new Set(expected.map(normalizedPhoto))];
    const available = details.map(normalizedPhoto);
    if (!wanted.length) return !available.length;
    return wanted[0] === available[0] && wanted.every((photo) => available.includes(photo));
}

/** The largest size eBay serves of a photo. Search results name each photo at 225 pixels, which is only a blur when it is shown big. */
export const fullSizePhoto = (url: string): string => /^https:\/\/i\.ebayimg\.com\/images\/g\/[^/]+\/s-l\d+\.(?:jpe?g|png|webp)$/i.test(url) ? url.replace(/\/s-l\d+(\.\w+)$/, "/s-l1600$1") : url;

type PhotoAlias = { url: string; duplicateOf: string };
/** Aliases come only from a byte comparison of this exact listing evidence version. */
export function sellerPhotoIdentity(url: string, duplicates: readonly PhotoAlias[] = []) {
    const aliases = new Map(duplicates.map(photo => [normalizedPhoto(photo.url), normalizedPhoto(photo.duplicateOf)]));
    const original = normalizedPhoto(url), visited = new Set<string>();
    let identity = original;
    while (aliases.has(identity)) {
        if (visited.has(identity)) return original;
        visited.add(identity);
        identity = aliases.get(identity)!;
    }
    return identity;
}

export function sellerPhotoUrls(images: readonly string[], duplicates: readonly PhotoAlias[] = []) {
    const photos = new Map<string, { url: string; size: number }>();
    for (const value of images) {
        try {
            const url = new URL(value);
            if (url.protocol !== "https:" || url.username || url.password || url.port || !/(^|\.)ebayimg\.com$/.test(url.hostname)) continue;
            const key = sellerPhotoIdentity(url.href, duplicates);
            const size = Number(url.pathname.match(/\/s-l(\d+)(?=\.)/)?.[1] ?? 0);
            const previous = photos.get(key);
            if (!previous || size > previous.size) photos.set(key, { url: url.href, size });
        } catch { /* Only supplied HTTPS seller-image URLs enter the gallery. */ }
    }
    return [...photos.values()].map(photo => fullSizePhoto(photo.url));
}
