import { type CardSearchRequest, matchesRawCondition } from "../../shared/card-search.ts";
import { heavyPlayWord, listedAsDamaged, sellerConditionClass } from "../../shared/condition-wording.ts";
import { anyCondition, supportedReview } from "../../shared/deals.ts";
import type { ConditionAssessment, ListingReview } from "../../shared/listing-review.ts";
import { aiSpendingFailure } from "../ai/spending.ts";
import { withAiUsageContext } from "../ai/usage-context.ts";
import { sellerDisclosesCardCrease, sellerDisclosesCardInk, sellerDisclosesCardPeel, sellerDisclosesCardTape, sellerDisclosesDamagedCondition,
    sellerDisclosesMintConflict, sellerDisclosesSevereDamage, unresolvedEdgeMark } from "../ebay/card-damage.ts";
import type { ListingDetails } from "../ebay/listings.ts";
import { gradeListingPhotos } from "../grading/photo-grade.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { observedCrease } from "./listing-condition.ts";
import { loadListingImages } from "./listing-images.ts";
import { normalizeSavedCondition, readReviewContext, saveReviewContext } from "./review-context.ts";

// The cheap full check settles which card a copy is, but its grade hardly tells a clean copy from a worn one. The
// Grade page's stronger AI then grades the cheapest copies confirmed as the right card, and its grade decides.

/** At about 1.2 cents each, the strong grades of one search cost up to 24 cents (a December 23 decision). */
export const STRONG_GRADE_COPIES = 20;
/** A grade sets aside several times its cost while it runs, so only a few overlap. */
export const STRONG_GRADE_WORKERS = 10;

/** Damage that a photo grade doesn't look for by name. It keeps a copy out, whatever its grade. */
export const sellerNamesDamage = (notes: readonly string[]) =>
    sellerDisclosesSevereDamage(notes) || sellerDisclosesCardTape(notes) || sellerDisclosesCardPeel(notes) || sellerDisclosesCardInk(notes);
/** The seller names a crease that the photo grade didn't find. */
const unseenCrease = (notes: readonly string[], assessment: ConditionAssessment | undefined) =>
    sellerDisclosesCardCrease(notes) && !assessment?.findings.some(observedCrease);

/** Whether the seller's words leave a copy's photo grade believable. They never set a grade. */
export function sellerWordsAllow({ title, cardCondition, conditionNotes }: Pick<ListingDetails, "title" | "cardCondition" | "conditionNotes">, review: ListingReview): boolean {
    const assessment = review.conditionAssessment, notes = [title, ...conditionNotes];
    if (sellerNamesDamage(notes) || unseenCrease(notes, assessment)) return false;
    // A strong grade outweighs the seller's general condition words.
    if (review.strongGrade) return true;
    if (unresolvedEdgeMark(review, title, cardCondition)) return false;
    if ((listedAsDamaged(title, cardCondition) || sellerDisclosesDamagedCondition(conditionNotes)) && assessment?.condition !== "damaged") return false;
    if (assessment?.condition === "near-mint" || assessment?.condition === "mint") {
        if (sellerDisclosesMintConflict(notes)) return false;
        // Two flat views cannot resolve a large discrepancy with a specific seller disclosure.
        if (review.photos.length <= 2 && /\b(?:MP|HP|(?:moderately|heavily)[ -]played)\s*$/i.test(title) &&
            !/\b(?:no|not|or|to|NM|LP|lightly played)\b|\d\s*HP\s*$|\//i.test(title.replace(/\d+\s*\/\s*\d+/g, ""))) return false;
    }
    return true;
}

/** The seller plainly says this copy is outside the searched condition. Those copies are graded last, never ruled out:
 * otherwise a Near Mint search could spend every strong grade on the cheapest worn copies. */
export function sellerSaysOutside(title: string, label: string | null | undefined, criteria: Pick<CardSearchRequest, "condition">): boolean {
    const field = sellerConditionClass(label), says = title.replace(/\d+\s*\/\s*\d+/g, "");
    const claimed = listedAsDamaged(title, label) ? "damaged" : heavyPlayWord(title) || heavyPlayWord(label ?? "") || field === "heavily-played" ? "heavily-played"
        : field === "moderately-played" || /\b(?:MP|moderately[ -]played)\b/i.test(says) && !/\b(?:no|not|or|to|NM|LP|lightly played)\b|\//i.test(says) ? "moderately-played" : null;
    return claimed !== null && !matchesRawCondition(criteria.condition, { condition: claimed, grade: 4 });
}

/** The full check confirmed the card, printing and offer, whatever its grade said. */
export function confirmedCard(review: ListingReview | undefined, criteria: CardSearchRequest): review is ListingReview {
    return Boolean(review && supportedReview(anyCondition(review), { ...criteria, condition: "any" }, true));
}

/** The photo numbers of the front and the back, as the full check described them. */
function sides(review: ListingReview): [number, number] {
    const photoOf = (area: "front" | "back") => review.conditionAssessment?.findings.find(item => item.area === area && item.photoIndices.length)?.photoIndices[0];
    const front = photoOf("front") ?? 1, back = photoOf("back") ?? (front === 2 ? 1 : 2);
    return front === back ? [1, 2] : [front, back];
}

/** The same finished check with the strong grade in place of the first one. */
export function withStrongGrade(review: ListingReview, criteria: CardSearchRequest, graded: ConditionAssessment, photos: [number, number]): ListingReview {
    const conditionAssessment = { ...graded, findings: graded.findings.map(item => ({ ...item, photoIndices: item.photoIndices.map(index => photos[index - 1]!) })) };
    return normalizeSavedCondition(criteria, { ...anyCondition(review), conditionAssessment, strongGrade: true });
}

const live = { images: loadListingImages, grade: gradeListingPhotos, read: readReviewContext, save: saveReviewContext };
/** Grade one checked copy again from its full-size front and back, charged to its search. Null when no grade came back. */
export function createStrongGrader(overrides: Partial<typeof live> = {}) {
    const deps = { ...live, ...overrides };
    return async (searchId: string, listingId: string, signal: AbortSignal): Promise<ListingReview | null> => {
        const saved = await deps.read(searchId, listingId);
        if (!saved || !confirmedCard(saved.review, saved.criteria)) return null;
        if (saved.review.strongGrade) return saved.review;
        const photos = sides(saved.review), urls = photos.map(index => saved.review.photos.find(photo => photo.index === index)?.url);
        if (!urls[0] || !urls[1]) return null;
        const ungraded = (status: string, problems: string[] = []) => {
            console.warn("strong-grade-missing", { searchId, listingId, status, problems });
            return null;
        };
        try {
            const { status, assessment, retake } = await withProviderContext({ searchId, listingId }, () => withAiUsageContext({ searchId, listingId, rawSearch: true }, async () => {
                const images = await deps.images([urls[0]!, urls[1]!], signal, { maxImages: 2 });
                return deps.grade(images.map(image => image.dataUrl), { signal });
            }));
            if (status !== "graded" || !assessment) return ungraded(status, retake?.problems);
            const review = withStrongGrade(saved.review, saved.criteria, assessment, photos);
            // A grade and condition that contradict each other are no grade.
            return review.conditionAssessment?.grade ? await deps.save(searchId, saved.criteria, review) : ungraded("contradictory");
        } catch (error) {
            signal.throwIfAborted();
            // Without a strong grade the search still has its first ones. Broken accounting stops it.
            if (aiSpendingFailure(error)?.code === "AI_ACCOUNTING") throw error;
            console.warn("strong-grade-failed", { searchId, error: error instanceof Error ? error.name : "unknown" });
            return null;
        }
    };
}
export const gradeStrongly = createStrongGrader();
