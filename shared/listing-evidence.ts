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
