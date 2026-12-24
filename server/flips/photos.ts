import { auctionStop } from "../auctions/stops.ts";
import { conditionCode, type ConditionCode } from "../../shared/photo-grade.ts";
import { compareCardNumbers } from "../../shared/card-number.ts";
import { isTwoEditionSet } from "../../shared/catalog-photo.ts";
import type { CardSearchRequest } from "../../shared/card-search.ts";
import { getListingDetails, type ListingDetails } from "../ebay/listings.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import { parseCardSearch } from "../search/card-search.ts";
import { passesPhotoChecks } from "../search/deal-evaluation.ts";
import { reviewListing } from "../search/listing-review.ts";
import { strongLook, withStrongGrade } from "../search/strong-grade.ts";
import { normalizeObservedFinish } from "../search/identity-values.ts";
import { observedBaseSetEdition } from "../search/listing-printing.ts";
import { listingSourceFingerprint } from "../search/listing-source.ts";
import { printedName } from "../identity/catalog-name.ts";
import { shadowlessTwin } from "./catalog.ts";
import type { FlipKind, FlipPrinting, FoilPrinting } from "./match.ts";
import { printedNumber } from "./number.ts";
import { logStage } from "./stages.ts";

// Find's own photo checks on a would-be flip: is it this card, and what condition do the photos
// show? A title can promise more than the card delivers, and a flip bought on that loses money.

export interface PhotoCheck { condition: ConditionCode | null; shippingCents: number | null; itemCents: number; /** The printing the photos show, when it isn't the one the title names. */ printing?: FlipPrinting }
export interface PhotoDependencies {
    review(input: { criteria: CardSearchRequest; listingId: string; searchId: string; mode: "initial" | "deep" }, signal?: AbortSignal): Promise<ListingReview>;
    details(id: string, options: { maxAgeHours: number; signal?: AbortSignal }): Promise<ListingDetails>;
    passes: typeof passesPhotoChecks;
    /** The number on the card in one photo, read without the seller's words. */
    number: typeof printedNumber;
    /** The stronger AI's look at the front and back. */
    strong: typeof strongLook;
    /** Finds a Base Set card's Shadowless printing. Without it, a Shadowless copy sold as Unlimited is only another card. */
    shadowless?: typeof shadowlessTwin;
}
const LIVE: PhotoDependencies = { review: reviewListing, details: getListingDetails, passes: passesPhotoChecks, number: printedNumber, strong: strongLook };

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

export function flipCriteria(printing: FoilPrinting, target: FlipKind): Required<CardSearchRequest> {
    return parseCardSearch({ name: printedName(printing.name), number: printing.number, set: printing.set,
        // Photos often can't tell holo from reverse holo, so that isn't asked when the card has only one of them.
        finish: printing.onlyFoil ? "any" : printing.finish,
        edition: printing.edition ?? (isTwoEditionSet(printing.set) ? "unlimited" : "any"),
        ...(target.kind === "graded" && { grader: target.grader, grade: target.grade }) });
}

const NO_DELIVERY_PRICE = "Delivery cost is not confirmed for your destination.", WHICH_FINISH = "Choose a finish to compare the same printing.";
/** Answers what only the photo check left open: the delivery price, which eBay's search result often leaves out and the full
 * listing has, and the finish when the card has only one foil. Any other open question still rules the copy out. */
export function withKnownAnswers(review: ListingReview, listing: ListingDetails, onlyFoil = false): ListingReview {
    const open = review.remainingQuestions ?? [], known = (question: string) => question === NO_DELIVERY_PRICE || onlyFoil && question === WHICH_FINISH;
    return !review.eligibleForComparison && review.verdict === "likely-match" && review.reviewStage === "condition" && review.reviewStatus === "complete" &&
        open.length > 0 && open.every(known) && listing.shipping !== null && listing.availability === "ACTIVE"
        ? { ...review, eligibleForComparison: true, remainingQuestions: [], warnings: review.warnings.filter(warning => !known(warning)) } : review;
}

/** The photos show the Shadowless print of a Base Set card: no stamp, no shadow behind the picture, and nothing in the years that says Unlimited. */
const looksShadowless = ({ printingAssessment: seen }: ListingReview) => seen?.release === "original-base-set" && observedBaseSetEdition(seen) === "shadowless";

/** The copy's condition and current price from its photos and full listing, whichever of them says it's in worse shape, or null when it shouldn't be bought as this card. */
export async function checkPhotos(printing: FoilPrinting, target: FlipKind, listingId: string, searchId: string, signal?: AbortSignal, dependencies: PhotoDependencies = LIVE): Promise<PhotoCheck | null> {
    const { review, details, passes, number, strong, shadowless } = dependencies;
    const no = (why: string, facts: object = {}) => { logStage(searchId, "photos", { itemId: listingId, passed: false, why, ...facts }); return null; };
    const criteria = flipCriteria(printing, target), input = { criteria, listingId, searchId };
    const ruledOut = (result: ListingReview) => result.preflightExcluded || result.identityTriage === "rejected" || result.identityStatus === "conflicting" ||
        // A copy without foil is still another card.
        printing.onlyFoil === true && Boolean(result.observations?.some(({ field, value }) => field === "finish" && normalizeObservedFinish(value) === "non-holo"));
    /** Checks the copy again as the Shadowless card, which asks for clearer proof of the years and can cost several times more. */
    const asShadowless = async (result: ListingReview): Promise<PhotoCheck | null | undefined> => {
        if (!shadowless || target.kind !== "raw" || criteria.edition !== "unlimited" || !looksShadowless(result)) return undefined;
        const twin = await shadowless(printing, signal);
        if (!twin) return undefined;
        logStage(searchId, "photos", { itemId: listingId, soldAs: "unlimited", photosShow: "shadowless" });
        const found = await checkPhotos(twin.printing, target, listingId, searchId, signal, { ...dependencies, shadowless: undefined });
        return found && { ...found, printing: twin };
    };
    let result = await review({ ...input, mode: "initial" }, signal), other = await asShadowless(result);
    if (other !== undefined) return other;
    if (ruledOut(result)) return no("another card or printing", { look: "first" });
    if (target.kind === "raw") result = await review({ ...input, mode: "deep" }, signal);
    other = await asShadowless(result);
    if (other !== undefined) return other;
    if (ruledOut(result)) return no("another card or printing", { look: "full" });
    // An answer that couldn't be used, or photos that didn't download, say nothing about the copy.
    if (result.analysisOutcome === "invalid-response" || result.analysisOutcome === "no-usable-photos" && (result.photoCoverage?.failed ?? 0) > 0) throw new Error("The photos couldn't be checked this time.");
    // The full listing holds the seller's notes, and shows whether the photos changed since they were checked.
    const listing = await details(listingId, { maxAgeHours: 1, signal });
    if (result.sourceFingerprint && listingSourceFingerprint(listing) !== result.sourceFingerprint) return no("the listing changed since its photos were checked");
    const known = withKnownAnswers(result, listing, printing.onlyFoil);
    if (listing.price === null || !passes(listing, known, criteria, Date.now())) return no("Find's photo checks", { verdict: known.verdict, open: known.remainingQuestions, condition: known.conditionAssessment?.condition });
    const assessment = target.kind === "raw" ? result.conditionAssessment : null;
    const seen = assessment ? conditionCode(assessment.condition) : null, said = sellerCondition(listing.cardCondition);
    if (target.kind === "raw" && !seen) return no("the photos don't show its condition");
    // Last, because it costs a photo read: the same card under another number can be worth far less.
    const front = result.observations?.find(({ field, source, photoIndex }) => field === "number" && source === "photo" && photoIndex)?.photoIndex;
    const photo = result.photos?.find(({ index }) => index === front)?.url;
    if (target.kind === "raw") {
        const printed = photo ? await number(photo, signal) : null;
        // The whole number has to be read: a "5" alone could be half of a guess.
        if (!printed || printing.number.includes("/") && !printed.includes("/") || compareCardNumbers(printed, printing.number) !== true) return no("the card number", { printed, wanted: printing.number });
    }
    // The first check is cheap and takes creases for glare, so a copy it would let through gets a stronger look at its condition.
    // Nothing can be worse than Damaged, so that needs no second opinion. A copy the stronger look can't grade, even from its
    // other photos, keeps the first check's condition: being unsure doesn't rule a copy out.
    let shows = seen, stronger: string | undefined;
    if (seen && seen !== "DMG" && said !== "DMG") {
        const { assessment: graded, photos, status } = await strong(known, searchId, signal ?? new AbortController().signal).catch(error => {
            signal?.throwIfAborted();
            // Running out of budget has to stop the search, and leaves this copy for later.
            if (auctionStop(error)) throw error;
            return { assessment: undefined, photos: [], status: "failed" };
        });
        const settled = graded && withStrongGrade(known, criteria, graded, photos).conditionAssessment;
        const settledCode = settled?.grade ? conditionCode(settled.condition) : null;
        shows = settledCode ?? seen;
        stronger = settledCode ? status : graded ? "contradictory" : status;
    }
    const condition = shows && WORST_FIRST.find(code => code === shows || code === said)!;
    const found = { condition, itemCents: Math.round(listing.price * 100), shippingCents: listing.shipping === null ? null : Math.round(listing.shipping * 100) };
    logStage(searchId, "photos", { itemId: listingId, passed: true, first: seen, seen: shows, said, stronger, ...found });
    return found;
}
/** The same check for a search that can price a Base Set copy as the Shadowless card its photos show. */
export const checkAsPrinted: typeof checkPhotos = (printing, target, listingId, searchId, signal, dependencies = { ...LIVE, shadowless: shadowlessTwin }) => checkPhotos(printing, target, listingId, searchId, signal, dependencies);
