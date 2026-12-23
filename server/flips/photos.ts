import type { CardPrinting } from "../../shared/market-value.ts";
import { conditionCode, type ConditionCode } from "../../shared/photo-grade.ts";
import { isTwoEditionSet } from "../../shared/catalog-photo.ts";
import type { CardSearchRequest } from "../../shared/card-search.ts";
import { getListingDetails, type ListingDetails } from "../ebay/listings.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import { parseCardSearch } from "../search/card-search.ts";
import { passesPhotoChecks } from "../search/deal-evaluation.ts";
import { reviewListing } from "../search/listing-review.ts";
import { listingSourceFingerprint } from "../search/listing-source.ts";
import { sameCatalogName } from "../identity/catalog-name.ts";
import type { FlipKind } from "./match.ts";

// Find's own photo checks on a would-be flip: is it this card, and what condition do the photos
// show? A title can promise more than the card delivers, and a flip bought on that loses money.

export interface PhotoCheck { condition: ConditionCode | null; shippingCents: number | null; itemCents: number }
export interface PhotoDependencies {
    review(input: { criteria: CardSearchRequest; listingId: string; searchId: string; mode: "initial" | "deep" }, signal?: AbortSignal): Promise<ListingReview>;
    details(id: string, options: { maxAgeHours: number; signal?: AbortSignal }): Promise<ListingDetails>;
    passes: typeof passesPhotoChecks;
}
const LIVE: PhotoDependencies = { review: reviewListing, details: getListingDetails, passes: passesPhotoChecks };

/** The seller's own grade for a raw card, from eBay's condition choices ("Lightly played (Excellent)"). */
export function sellerCondition(text: string | null): ConditionCode | null {
    const [, choice] = /^\s*(near mint|lightly played|moderately played|heavily played|damaged)/i.exec(text ?? "") ?? [];
    return choice ? ({ "near mint": "NM", "lightly played": "LP", "moderately played": "MP", "heavily played": "HP", damaged: "DMG" } as const)[choice.toLowerCase() as "damaged"] : null;
}
const WORST_FIRST: readonly ConditionCode[] = ["DMG", "HP", "MP", "LP", "NM"];

/** What the seller says the card's condition is, or null when the listing doesn't. Costs one eBay call and no AI. */
export async function askSeller(listingId: string, signal?: AbortSignal): Promise<ConditionCode | null> {
    return sellerCondition((await getListingDetails(listingId, { maxAgeHours: 1, signal })).cardCondition);
}

/** The name printed on the card: the catalog's "Sylveon EX (Full Art)" reads "Sylveon EX". */
export function printedName(name: string): string {
    const shorter = name.replace(/\s*\([^()]*\)\s*$/, "");
    return shorter && shorter !== name && sameCatalogName(shorter, name) ? printedName(shorter) : name;
}

export function flipCriteria(printing: CardPrinting, target: FlipKind): Required<CardSearchRequest> {
    // A promo's own number ("SM241") settles which set it's from, and the catalog's name for that set isn't on the card.
    const promo = /\bpromos?\b/i.test(printing.set) && /^[a-z]{2,}-?\d/i.test(printing.number);
    return parseCardSearch({ name: printedName(printing.name), number: printing.number, set: promo ? "" : printing.set, finish: printing.finish,
        edition: printing.edition ?? (isTwoEditionSet(printing.set) ? "unlimited" : "any"),
        ...(target.kind === "graded" && { grader: target.grader, grade: target.grade }) });
}

/** The copy's condition and current price from its photos and full listing, whichever of them says it's in worse shape, or null when it shouldn't be bought as this card. */
export async function checkPhotos(printing: CardPrinting, target: FlipKind, listingId: string, searchId: string, signal?: AbortSignal, { review, details, passes }: PhotoDependencies = LIVE): Promise<PhotoCheck | null> {
    const criteria = flipCriteria(printing, target), input = { criteria, listingId, searchId };
    const ruledOut = (result: ListingReview) => result.preflightExcluded || result.identityTriage === "rejected" || result.identityStatus === "conflicting";
    let result = await review({ ...input, mode: "initial" }, signal);
    if (ruledOut(result)) return null;
    if (target.kind === "raw") result = await review({ ...input, mode: "deep" }, signal);
    if (ruledOut(result)) return null;
    // The full listing holds the seller's notes, and shows whether the photos changed since they were checked.
    const listing = await details(listingId, { maxAgeHours: 1, signal });
    if (result.sourceFingerprint && listingSourceFingerprint(listing) !== result.sourceFingerprint) return null;
    if (listing.price === null || !passes(listing, result, criteria, Date.now())) return null;
    const assessment = target.kind === "raw" ? result.conditionAssessment : null;
    const seen = assessment ? conditionCode(assessment.condition) : null, said = sellerCondition(listing.cardCondition);
    if (target.kind === "raw" && !seen) return null;
    const condition = seen && WORST_FIRST.find(code => code === seen || code === said)!;
    return { condition, itemCents: Math.round(listing.price * 100), shippingCents: listing.shipping === null ? null : Math.round(listing.shipping * 100) };
}
