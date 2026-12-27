import type { ListingDetails } from "../ebay/listings.ts";
import { sellerCeiling } from "../../shared/condition-wording.ts";
import { normalizedPhoto } from "../../shared/listing-evidence.ts";

// An ungraded copy can only be judged when its listing shows the very card the buyer gets, from more than one side.
// This is settled from what eBay already said, before any photo check is paid for.

/** Why a Buy It Now listing can't be judged as one ungraded copy, or null. No photo at all means eBay left the count out:
 * the listing itself has to be opened first (photosFromListing). Only an opened listing says how many are for sale. */
export function unprovenCopy({ images, buyingOption, title, copies, otherCopy }: Pick<ListingDetails, "images" | "buyingOption" | "title" | "copies" | "otherCopy">): string | null {
    if (buyingOption !== "FIXED_PRICE") return null;
    if (images.length === 1) return "The listing has only one photo.";
    if ((copies ?? 1) > 1) return "The seller has several of these, so the one you get may not be the one in the photos.";
    return otherCopy || saysOtherCopy(title) ? "The seller says the photos may not show the card you get." : null;
}

export type GalleryListing = Pick<ListingDetails, "id" | "images" | "title" | "condition" | "buyingOption" | "price" | "shipping" | "copies" | "otherCopy"> & {
    seller: string | null;
    /** Active, but never a pick for another reason. Its photos still count against the others that use them. */
    refused?: boolean;
};

/** How a seller tells several copies apart in their titles: "#1" and "#2", "copy A" and "copy B". A card number such as 9/64 is no such mark. */
const copyMark = (title: string) => /(?:#\s*|\bcopy\s+#?)(\d{1,2}|[a-z])\b(?!\s*\/)/i.exec(title)?.[1]?.toLowerCase() ?? null;

/** The cheaper of two listings that offer one real card twice: the same seller, the same photos, and nothing that tells two copies apart.
 * Null when they may be different copies, or when either can't be judged by its photos. The one with a known delivered price stays, the cheaper one when both have it.
 * Without any, the asking price decides. */
function sameCardTwice(listings: readonly GalleryListing[]): GalleryListing | null {
    const [a, b] = listings;
    if (listings.length !== 2 || !a || !b || !a.seller || a.seller !== b.seller || a.buyingOption !== "FIXED_PRICE" || b.buyingOption !== "FIXED_PRICE" ||
        copyMark(a.title) !== copyMark(b.title) || sellerCeiling(a.title, a.condition) !== sellerCeiling(b.title, b.condition)) return null;
    if (listings.some(row => row.refused || unprovenCopy(row))) return null;
    const delivered = (row: GalleryListing) => row.price !== null && row.shipping !== null;
    if (delivered(a) !== delivered(b)) return delivered(a) ? a : b;
    const cost = (row: GalleryListing) => (row.price ?? Infinity) + (row.shipping ?? 0);
    return cost(a) < cost(b) || cost(a) === cost(b) && a.id < b.id ? a : b;
}

/** Listings left out because they share one whole gallery, which can't show the copy of each. One card its seller listed twice keeps its
 * cheaper listing. `bothTwins` leaves its dearer one in too, for after the search has settled which of them it opened. */
export function sharedGalleries(listings: Iterable<GalleryListing>, bothTwins = false): Set<string> {
    const galleries = new Map<string, GalleryListing[]>();
    for (const listing of listings) {
        const photos = [...new Set(listing.images.map(normalizedPhoto))];
        if (photos.length < 2) continue;
        const gallery = JSON.stringify(photos.sort());
        galleries.set(gallery, [...galleries.get(gallery) ?? [], listing]);
    }
    return new Set([...galleries.values()].filter(group => group.length > 1).flatMap(group => {
        const kept = sameCardTwice(group);
        return kept && bothTwins ? [] : group.filter(row => row !== kept).map(row => row.id);
    }));
}

const PHOTO = String.raw`(?:photo(?:graph)?|image|picture|pic|scan)s?`, CARD = String.raw`(?:cards?|cop(?:y|ies)|items?|ones?)`;
const OTHER_COPY = [
    String.raw`\b(?:stock|sample|representative) ${PHOTO}\b`,
    String.raw`\b${PHOTO} (?:is|are) (?:just |only )?(?:an? )?(?:stock|samples?|examples?|representative)\b`,
    String.raw`\b${PHOTO} (?:is |are )?(?:just |only )?for (?:reference|illustration|illustrative|example)\b`,
    String.raw`\b(?:not|isn['\u2019]?t) (?:necessarily |always )?(?:be )?the (?:exact|actual|same) ${CARD}\b`,
    String.raw`\breceive (?:only )?(?:one|1|a random one|a random ${CARD}) (?:of|from) (?:these|those|the|several|many|multiple)\b`,
    String.raw`\b${CARD} (?:that )?(?:you(?:['\u2019]?ll| will)?|buyers?(?: will)?) (?:receive|get) (?:may|might|can|could|will) (?:vary|differ|be different|not be|be similar)\b`,
].map(source => new RegExp(source, "i"));
/** "We never use stock photos", or a shop's standing rule for other listings: "if a stock photo is used, ...". */
const NOT_THIS_ONE = /\b(?:no|not|never|without|if|when|where|unless|some|sometimes|occasionally|other listings|otherwise|(?:may|might|can) (?:use|be|contain|include))\b|n['\u2019]?t\b/i;
/** The seller promises the pictured card itself. */
const THIS_COPY = /\b(?:exact|actual|same|very) (?:card|copy|item|one)s? (?:that )?(?:you(?:['\u2019]?ll| will)? (?:receive|get|be getting)|(?:is |are )?(?:pictured|shown|in the (?:photo|picture|image)s?))|\b(?:receive|get|getting) (?:the )?(?:exact |actual |same |very )?(?:card|copy|item|one)s? (?:that is |that['\u2019]s )?(?:pictured|shown|in the (?:photo|picture|image)s?)|\b(?:photo|picture|image)s? (?:is|are|shows?) (?:of )?the (?:actual|exact) (?:card|copy|item)\b/i;

/** Whether a seller's own words say that the buyer may get another copy than the one in the photos. */
export function saysOtherCopy(text: string): boolean {
    const parts = text.split(/[.!?;|\n]+/).map(part => part.replace(/\s+/g, " ").trim());
    const promises = (part: string) => THIS_COPY.test(part) && !/\bnot\b|n['\u2019]t\b/i.test(part);
    return !parts.some(promises) && parts.some(part => OTHER_COPY.some(words => words.test(part) && !NOT_THIS_ONE.test(part.replace(words, " "))));
}
