export interface ListingLink { itemId: string; url: string }
const NUMBER = /^\d{9,15}$/;

// Extract identifiers only. The server never follows or fetches submitted URLs.
export function parseListingLink(value: unknown): ListingLink | null {
    if (typeof value !== "string" || value.length > 8192) return null;
    const input = value.trim();
    let id: string; let variation = "0";
    if (NUMBER.test(input)) id = input;
    else {
        const api = /^v1\|(\d{9,15})\|(\d{1,15})$/.exec(input);
        if (api) { id = api[1]; variation = api[2]; }
        else {
            let url: URL;
            try { url = new URL(/^((www|m)\.)?ebay\.com\//i.test(input) ? `https://${input}` : input); } catch { return null; }
            if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port ||
                !(url.hostname === "ebay.com" || url.hostname.endsWith(".ebay.com"))) return null;
            const match = /^\/itm\/(?:[^/]+\/)?(\d{9,15})\/?$/.exec(url.pathname);
            if (!match) return null;
            id = match[1];
            const variants = url.searchParams.getAll("var");
            if (variants.length > 1 || variants.length && !/^\d{1,15}$/.test(variants[0])) return null;
            variation = variants[0] ?? "0";
        }
    }
    return { itemId: `v1|${id}|${variation}`, url: `https://www.ebay.com/itm/${id}${variation !== "0" ? `?var=${variation}` : ""}` };
}

/** Bare item numbers identify live listings. Sandbox auctions require an explicit Sandbox URL. */
export function parseAuctionLink(value: string) {
    const input = value.trim();
    if (input.length > 8192) return null;
    let mode: "reminder" | "sandbox" = "reminder";
    let listing = input;
    if (!NUMBER.test(input) && !/^v1\|\d{9,15}\|0$/.test(input)) {
        try {
            const url = new URL(/^https?:\/\//i.test(input) ? input : "https://" + input);
            if (["sandbox.ebay.com", "www.sandbox.ebay.com"].includes(url.hostname)) mode = "sandbox";
            else if (!["ebay.com", "www.ebay.com", "m.ebay.com"].includes(url.hostname)) return null;
            listing = url.href;
        } catch { return null; }
    }
    const link = parseListingLink(listing);
    return link?.itemId.endsWith("|0") ? { itemId: link.itemId, mode } : null;
}
