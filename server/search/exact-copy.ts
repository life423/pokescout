import type { ListingDetails } from "../ebay/listings.ts";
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

/** Listings that share one whole gallery. It can't identify the copy of any of them, whatever their prices. */
export function sharedGalleries(listings: Iterable<Pick<ListingDetails, "id" | "images">>): Set<string> {
    const first = new Map<string, string>(), shared = new Set<string>();
    for (const { id, images } of listings) {
        const photos = [...new Set(images.map(normalizedPhoto))];
        if (photos.length < 2) continue;
        const gallery = JSON.stringify(photos.sort()), previous = first.get(gallery);
        if (previous) { shared.add(previous); shared.add(id); }
        else first.set(gallery, id);
    }
    return shared;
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
