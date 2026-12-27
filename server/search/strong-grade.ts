import { compareCardNumbers, normalizeCardNumber } from "../../shared/card-number.ts";
import { type CardSearchRequest, matchesRawCondition } from "../../shared/card-search.ts";
import { severity, worseThan } from "../../shared/condition-decision.ts";
import { heavyPlayWord, listedAsDamaged, sellerCeiling, sellerConditionClass } from "../../shared/condition-wording.ts";
import { anyCondition, supportedReview } from "../../shared/deals.ts";
import type { ConditionAssessment, ListingReview } from "../../shared/listing-review.ts";
import { MAX_CLOSE_UPS } from "../../shared/photo-grade.ts";
import { aiSpendingFailure, SearchCostLimitError } from "../ai/spending.ts";
import { withAiUsageContext } from "../ai/usage-context.ts";
import { sellerDisclosesCardCrease, sellerDisclosesCardInk, sellerDisclosesCardPeel, sellerDisclosesCardTape, sellerDisclosesDamagedCondition,
    sellerDisclosesMintConflict, sellerDisclosesSevereDamage, unresolvedEdgeMark } from "../ebay/card-damage.ts";
import type { ListingDetails } from "../ebay/listings.ts";
import { bestDealGrader, gradeListingPhotos } from "../grading/photo-grade.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { lookupFinishPrinting } from "./catalog/catalog.ts";
import { cautiousAssessment, hiddenInHolder, showsNoSingleCard } from "./cautious-grade.ts";
import { cornersHidden, withoutCorners } from "./cropped-photos.ts";
import { type FoilFinish, foilFinish, isFoilFinish, plainCard, reverseByMark, reverseInPhotos, reverseMark, soldInBothFoils, soldPlainOrReverse } from "./foil-area.ts";
import { promoNumber } from "../../shared/sets.ts";
import { observedCrease, recommendable } from "./listing-condition.ts";
import { loadListingImages } from "./listing-images.ts";
import { printedMarks } from "./printed-number.ts";
import { normalizeSavedCondition, readReviewContext, saveReviewContext } from "./review-context.ts";
import { type WholePhotos, wholePhotos } from "./whole-photos.ts";

// The cheap full check settles which card a copy is, but its grade hardly tells a clean copy from a worn one. The Grade
// page's stronger AI then grades the copies that could still change the picks (grade-need.ts), and its grade decides.

/** A grade sets aside several times its cost while it runs, and the more run at once, the more are paid for after one of them
 * has settled the matter. In saved searches 6 cost a tenth less than 10. */
export const STRONG_GRADE_WORKERS = 6;

/** Damage that a photo grade doesn't look for by name. It keeps a copy out, whatever its grade. */
export const sellerNamesDamage = (notes: readonly string[]) =>
    sellerDisclosesSevereDamage(notes) || sellerDisclosesCardTape(notes) || sellerDisclosesCardPeel(notes) || sellerDisclosesCardInk(notes);
/** The seller names a crease that the photo grade didn't find. */
export const unseenCrease = (notes: readonly string[], assessment: ConditionAssessment | undefined) =>
    sellerDisclosesCardCrease(notes) && !assessment?.findings.some(observedCrease);
/** The best condition a creased card can have. A copy this worn already counts as worn enough for the crease its seller names. */
const CREASED_BEST = "moderately-played";

/** The seller's own words that rule a copy out, for the server log. */
export const damagingWords = (notes: readonly string[]) =>
    (notes.find(note => sellerNamesDamage([note]) || sellerDisclosesCardCrease([note])) ?? "condition").slice(0, 160);

/** Whether the seller's words leave a copy's photo grade believable. They never set a grade. */
export function sellerWordsAllow({ title, cardCondition, conditionNotes }: Pick<ListingDetails, "title" | "cardCondition" | "conditionNotes">, review: ListingReview): boolean {
    const assessment = review.conditionAssessment, notes = [title, ...conditionNotes];
    if (sellerNamesDamage(notes) || unseenCrease(notes, assessment) && (!assessment?.condition || worseThan(CREASED_BEST, assessment.condition))) return false;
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
    // A creased card is at best moderately played.
    const fits = (condition: string) => matchesRawCondition(criteria.condition, { condition });
    if (sellerDisclosesCardCrease([title]) && !["moderately-played", "heavily-played", "damaged"].some(fits)) return true;
    const field = sellerConditionClass(label), says = title.replace(/\d+\s*\/\s*\d+/g, "");
    const claimed = listedAsDamaged(title, label) ? "damaged" : heavyPlayWord(title) || heavyPlayWord(label ?? "") || field === "heavily-played" ? "heavily-played"
        : field === "moderately-played" || /\b(?:MP|moderately[ -]played)\b/i.test(says) && !/\b(?:no|not|or|to|NM|LP|lightly played)\b|\//i.test(says) ? "moderately-played" : null;
    return claimed !== null && !fits(claimed);
}

/** No photo grade could put this copy among the picks: its seller names damage that keeps it out, or calls it worse than the
 * search allows, and a grade never goes above the seller's own word for heavy play or damage. Feraligatr 5/111, December 25:
 * a Near Mint search paid for strong grades of copies titled "DMG" and "HP Damaged". */
export function sellerRulesOut(title: string, label: string | null | undefined, criteria: Pick<CardSearchRequest, "condition">): boolean {
    if (sellerNamesDamage([title])) return true;
    // The photos show the crease and it counts as damage, or they don't and the copy is only kept when it is moderately played or worse.
    if (sellerDisclosesCardCrease([title]) && !["moderately-played", "heavily-played", "damaged"].some(condition => matchesRawCondition(criteria.condition, { condition }))) return true;
    const ceiling = sellerCeiling(title, label), worse = ["near-mint", "lightly-played", "moderately-played", "heavily-played", "damaged"];
    return ceiling !== null && !worse.slice(worse.indexOf(ceiling)).some(condition => matchesRawCondition(criteria.condition, { condition }));
}

/** The seller's title says this copy fits the one condition searched for. The app's grade still decides whether it does.
 * eBay's own condition field doesn't count for the clean ones, because many sellers leave it at Near mint. */
export function sellerSaysWithin(title: string, label: string | null | undefined, criteria: Pick<CardSearchRequest, "condition">): boolean {
    const wanted = criteria.condition ?? "any";
    if (wanted === "any" || wanted === "exclude-damaged" || sellerSaysOutside(title, label, criteria)) return false;
    const says = title.replace(/\d+\s*\/\s*\d+/g, ""), field = sellerConditionClass(label);
    if (/\b(?:not|no|non|isn'?t|almost|nearly)\s+(?:quite\s+)?(?:near[ -]?mint|nm|mint|lp|mp)\b/i.test(says)) return false;
    const claims = [
        ...(listedAsDamaged(title, label) ? ["damaged"] : []),
        ...(heavyPlayWord(title) || heavyPlayWord(label ?? "") || field === "heavily-played" ? ["heavily-played"] : []),
        ...(/\b(?:MP|moderately[ -]played)\b/i.test(says) || field === "moderately-played" ? ["moderately-played"] : []),
        ...(/\b(?:LP|lightly[ -]played)\b/i.test(says) || field === "lightly-played" ? ["lightly-played"] : []),
    ];
    // A title such as "LP/NM" promises no more than its lower word. Few titles say Mint, so a Mint search starts with Near mint ones too.
    if (!claims.length && /\b(?:near[ -]?mint|NM|mint)\b/i.test(says)) return ["mint", "near-mint", "mint-or-near-mint", "lightly-played-or-better", "moderately-played-or-better"].includes(wanted);
    return claims.length > 0 && matchesRawCondition(wanted, { condition: claims[0]! });
}

/** The same finished check with its condition left out, and with a stand-in for a grade it could not give. The stand-in only
 * lets the copy be graded: the saved check keeps none, so without a strong grade the copy is never a pick. */
export function beforeGrade(review: ListingReview): ListingReview {
    if (!review.gradeOpen) return anyCondition(review);
    const { gradeOpen: _, unsettled: __, ...rest } = review;
    return { ...rest, eligibleForComparison: !review.awaitingDelivery, reviewStatus: "complete", conditionStatus: "complete",
        cautiousGrade: true, conditionAssessment: { ...review.conditionAssessment!, condition: "damaged", grade: null, cgcGrade: null } };
}
/** The full check confirmed the card, printing and offer, whatever its grade said. */
export function confirmedCard(review: ListingReview | undefined, criteria: CardSearchRequest): review is ListingReview {
    return Boolean(review && supportedReview(beforeGrade(review), { ...criteria, condition: "any" }, true));
}

/** The photo numbers of the front and the back, as the full check described them. */
function sides(review: ListingReview): [number, number] {
    const photoOf = (area: "front" | "back") => review.conditionAssessment?.findings.find(item => item.area === area && item.photoIndices.length)?.photoIndices[0];
    const front = photoOf("front") ?? 1, back = photoOf("back") ?? (front === 2 ? 1 : 2);
    return front === back ? [1, 2] : [front, back];
}

/** The photos to send when the grader couldn't use a copy's front and back: another view of the side it asked for, the two sides
 * swapped, or the same two with the listing's other photos. Null when the listing has nothing more to show. */
export function otherPhotos(review: ListingReview, [front, back]: [number, number], retake: { problems: string[]; role: string } | null): [number, number, ...number[]] | null {
    const rest = review.photos.map(photo => photo.index).filter(index => index !== front && index !== back), wrongSide = retake?.problems.includes("wrong-side");
    if (retake?.role === "front" || retake?.role === "back") {
        const shown = review.conditionAssessment?.findings.filter(item => item.area === retake.role).flatMap(item => item.photoIndices) ?? [];
        const other = rest.find(index => shown.includes(index)) ?? (wrongSide ? rest[0] : undefined);
        if (other !== undefined) return retake.role === "front" ? [other, back] : [front, other];
    }
    if (wrongSide) return [back, front];
    return rest.length ? [front, back, ...rest.slice(0, MAX_CLOSE_UPS)] : null;
}

/** The whole front and back to send in place of a pair the grader turned down. A side that was already whole stays, unless it is
 * the one the grader asked for again and another photo shows it whole. Null when no better pair is known. */
export function wholePair(whole: WholePhotos, [front, back]: [number, number], retake: { role: string } | null): [number, number] | null {
    const pick = (side: "front" | "back", sent: number) => {
        const others = whole[side].filter(index => index !== sent);
        return whole[side].includes(sent) && (retake?.role !== side || !others.length) ? sent : others[0];
    };
    const pair = [pick("front", front), pick("back", back)] as const;
    return pair[0] === undefined || pair[1] === undefined || pair[0] === front && pair[1] === back ? null : [pair[0], pair[1]];
}
/** The grader was sent a part of the card, or the other side, where the whole front or back belongs. */
const wrongPhoto = (problems: readonly string[] = []) => problems.some(problem => problem === "cropped" || problem === "wrong-side");

/** All the photos of a copy are looked at before it is called near mint. */
const nearMint = (assessment: ConditionAssessment | null) => assessment?.condition != null && severity(assessment.condition) === 0;

/** The same finished check with the strong grade in place of the first one. */
export function withStrongGrade(review: ListingReview, criteria: CardSearchRequest, graded: ConditionAssessment, photos: readonly number[], read?: ConditionAssessment, cropped = false): ListingReview {
    /** The same answer with the listing's own photo numbers. */
    const numbered = (answer: ConditionAssessment) => ({ ...answer, findings: answer.findings.map(item => ({ ...item, photoIndices: item.photoIndices.map(index => photos[index - 1]!) })) });
    return normalizeSavedCondition(criteria, { ...beforeGrade(review), conditionAssessment: numbered(graded), readAssessment: read && numbered(read), cornersCropped: cropped || undefined,
        cautiousGrade: undefined, photoAssessment: undefined, strongGrade: true });
}
/** The same check with the best condition the photos prove, for a copy the strong grader can't settle. */
export const withCautiousGrade = (review: ListingReview, criteria: CardSearchRequest, strong?: ConditionAssessment | null, problems?: readonly string[]) =>
    normalizeSavedCondition(criteria, { ...beforeGrade(review), conditionAssessment: cautiousAssessment(review.photoAssessment ?? review.conditionAssessment!, strong, problems), photoAssessment: undefined, strongGrade: true, cautiousGrade: true });

/** Run paid AI work on one copy as part of its search. */
const charged = <T>(searchId: string, listingId: string, work: () => Promise<T>) =>
    withProviderContext({ searchId, listingId }, () => withAiUsageContext({ searchId, listingId, rawSearch: true }, work));
const usable = (result: Awaited<ReturnType<typeof gradeListingPhotos>> | null) => result?.status === "graded" && result.assessment ? result.assessment : null;
/** The photos in which a check saw wear. */
const wornPhotos = (assessment: ConditionAssessment | null | undefined) => [...new Set((assessment?.findings ?? [])
    .filter(item => !["none-visible", "unassessable"].includes(item.severity)).flatMap(item => item.photoIndices))];
/** The grader never saw the whole card, because its photos couldn't be told apart. The copy keeps its first grade. */
const MIXED_PHOTOS = "mixed-photos";
const look = { images: loadListingImages, grade: gradeListingPhotos, whole: wholePhotos };
/** What the strong grader makes of a checked copy's full-size front and back, and the photos it was sent. When those can't be
 * graded, a small look at all the photos finds the whole front and back, or else its other photos get one try. All the photos are looked at when the two sides look near
 * mint, or better than the first check found with photos the grader wasn't sent: a crease or a scratch often shows only in a
 * close-up, and a mark seen in a single photo passes for a reflection. A better grade that never saw them doesn't count. `assessment` is missing when no grade came back. `numbers` are the collector
 * numbers it read, each from the photos alone. `everyPhoto` looks at all the photos whatever
 * the two sides show, or at as many as the search can still pay for. */
export async function strongLook(review: ListingReview, searchId: string, signal: AbortSignal, deps: typeof look = look, everyPhoto = false): Promise<{ assessment?: ConditionAssessment; /** The answer before any rule of ours. */ read?: ConditionAssessment; cropped?: boolean; photos: readonly number[]; status: string; problems?: string[]; numbers?: string[] }> {
    const { listingId } = review;
    const load = async (photos: readonly number[]) => {
        const urls = photos.flatMap(index => review.photos.find(photo => photo.index === index)?.url ?? []);
        return urls.length < photos.length ? null : (await deps.images(urls, signal, { maxImages: urls.length })).map(image => image.dataUrl);
    };
    const numbers: string[] = [];
    const ask = async (images: string[] | null) => {
        const result = images && await charged(searchId, listingId, () => deps.grade(images, { signal }));
        if (result?.card?.number) numbers.push(result.card.number);
        return result;
    };
    const [first, second] = review.strongGradePhotos ?? [], pair: [number, number] = first && second ? [first, second] : sides(review);
    /** Every photo the grader has looked at, a blurry one it turned down included. */
    const sent = new Set<number>(pair);
    let photos: readonly number[] = pair, images = await load(photos);
    // Another photo may show the corners that a cropped front and back leave out.
    const wider = images && await cornersHidden(images) ? otherPhotos(review, pair, null) : null;
    if (wider) { photos = wider; wider.forEach(index => sent.add(index)); images = await load(photos); }
    let result = await ask(images), unsorted = false;
    if (!wider && (result?.status === "retake" || result?.status === "ungradable")) {
        let whole: WholePhotos | null = null;
        if (review.photos.length > 2) try { whole = await charged(searchId, listingId, () => deps.whole(review.photos, signal)); } catch (error) {
            // Without this look the other photos still get their try. Only broken accounting stops the work.
            signal.throwIfAborted();
            if (aiSpendingFailure(error)?.code === "AI_ACCOUNTING") throw error;
            unsorted = true;
            console.warn("strong-grade-whole-photos-failed", { searchId, listingId, error: error instanceof Error ? error.name : "unknown" });
        }
        const more = whole && wholePair(whole, pair, result.retake) || otherPhotos(review, pair, result.retake);
        console.info("strong-grade-retake", { searchId, listingId, problems: result.retake?.problems, role: result.retake?.role, sent: pair, whole, next: more });
        if (more) { photos = more; more.forEach(index => sent.add(index)); images = await load(photos); result = await ask(images); }
    }
    const before = review.photoAssessment ?? review.conditionAssessment, worn = wornPhotos(before);
    /** A better condition than the first check's, given without all the photos in which that check saw wear. */
    const unseen = () => {
        const now = usable(result)?.condition, first = before?.condition ?? (review.gradeOpen ? "damaged" : "near-mint");
        return now != null && worseThan(first, now) && worn.some(index => !sent.has(index));
    };
    let closeUps = [...new Set([...worn, ...review.photos.map(photo => photo.index)])].filter(index => !photos.includes(index)).slice(0, MAX_CLOSE_UPS);
    if (photos.length === 2 && closeUps.length && (everyPhoto || nearMint(usable(result)) || unseen())) {
        try {
            let all = [...photos, ...closeUps], views = await load(all), second: typeof result = null;
            for (;;) try { second = await ask(views); break; } catch (error) {
                // Each photo needs money set aside, so a search near its limit looks at half as many.
                if (!everyPhoto || closeUps.length < 2 || !(aiSpendingFailure(error) instanceof SearchCostLimitError)) throw error;
                closeUps = closeUps.slice(0, Math.floor(closeUps.length / 2));
                all = [...photos, ...closeUps]; views = views && views.slice(0, all.length);
            }
            if (usable(second)) { photos = all; all.forEach(index => sent.add(index)); images = views; result = second; }
        } catch (error) {
            // The first grade is paid for and still stands. Only broken accounting stops the work; a cost limit stops the next copy.
            signal.throwIfAborted();
            if (aiSpendingFailure(error)?.code === "AI_ACCOUNTING") throw error;
            console.warn("strong-grade-close-ups-failed", { searchId, listingId, error: error instanceof Error ? `${error.name}: ${error.message}`.slice(0, 200) : "unknown" });
        }
    }
    // Nobody could say which photos show the whole card, and the grader was sent the wrong ones: that tells nothing about the card.
    if (unsorted && result?.status !== "graded" && wrongPhoto(result?.retake?.problems)) return { photos, status: MIXED_PHOTOS, problems: result?.retake?.problems };
    if (unseen()) return { photos, status: "unseen-wear" };
    if (result?.status !== "graded" || !result.assessment) return { photos, status: result?.status ?? "no-photo", problems: result?.retake?.problems };
    const cropped = Boolean(images && await cornersHidden(images));
    return { photos, status: "graded", numbers, read: result.read ?? undefined, cropped, assessment: cropped ? withoutCorners(result.assessment) : result.assessment };
}

const live = { ...look, marks: printedMarks, foil: foilFinish, mark: reverseByMark, plain: plainCard, printing: lookupFinishPrinting, read: readReviewContext, save: saveReviewContext };
/** How many photos of the front are enlarged to read its number. */
const NUMBER_PHOTOS = 3;
/** How many photos of the front are looked at to see where its foil is. */
const FOIL_PHOTOS = 2;
/** The addresses of the copy's front photos, best first. */
function frontUrls(review: ListingReview, field: "number" | "finish", photos: readonly number[]): string[] {
    const cited = review.observations.filter(item => item.source === "photo" && item.field === field).map(item => item.photoIndex);
    const fronts = review.conditionAssessment?.findings.filter(item => item.area === "front").flatMap(item => item.photoIndices) ?? [];
    return [...new Set([photos[0], ...cited, ...fronts].flatMap(index => review.photos.find(photo => photo.index === index)?.url ?? []))];
}
/** Whether the number printed on a copy is the searched card's. The full check reads the photos together with the seller's title
 * and can repeat a wrong number from it: an ordinary Jolteon 20/64 sold as the holo 4/64 became the best deal. The strong grader
 * never sees the title. When it read none, the enlarged front decides. When it read another number, the searched one needs more
 * readings than the others: one enlarged reading put 29/132 back as 14/132. A number nobody could read says nothing against the
 * copy. `enlarged` are the numbers read from the enlarged fronts, `printed` the number that decided. */
async function numberAgrees(review: ListingReview, wanted: string, numbers: readonly string[], photos: readonly number[], read: (url: string) => Promise<string | null>) {
    const agrees = (printed: string) => compareCardNumbers(printed, wanted) === true;
    if (numbers.length && numbers.every(agrees)) return { agrees: true };
    const other = numbers.findLast(number => !agrees(number)), enlarged: string[] = [];
    let lead = numbers.reduce((sum, number) => sum + (agrees(number) ? 1 : -1), 0);
    for (const url of frontUrls(review, "number", photos).slice(0, NUMBER_PHOTOS)) {
        const printed = await read(url);
        if (!printed) continue;
        enlarged.push(printed);
        // A promo 22 read as a bare 2 is no proof of 2/62.
        if (agrees(printed) && normalizeCardNumber(wanted)?.total != null && normalizeCardNumber(printed)?.total == null) continue;
        lead += agrees(printed) ? 1 : -1;
        if (lead) return { agrees: lead > 0, printed: lead > 0 || !agrees(printed) ? printed : other, enlarged };
    }
    return { agrees: !other, printed: other, enlarged };
}
/** The HP a seller's title gives the card. */
const titleHp = (title: string) => { const said = /\b(\d{2,3})\s*hp\b|\bhp[\s:]*(\d{2,3})\b/i.exec(title.replace(/\d+\s*\/\s*\d+/g, " ")); return said ? Number(said[1] ?? said[2]) : null; };
/** The set symbol and the copyright line stand beside the number. When the full check could read neither, its number most likely came
 * from the seller's words: a gold Terapagos ex passed as the 170/142 its title named. */
function blurredFoot(review: ListingReview) {
    const values = (feature: string) => review.printingAssessment?.observations.filter(item => item.feature === feature).map(item => item.value) ?? [];
    return ["expansion-symbol", "copyright-line"].every(feature => values(feature).includes("unreadable") && !values(feature).includes("present"));
}
/** The same check of a copy that turned out to be another card. */
function anotherCard(review: ListingReview, field: "number" | "finish", value: string | null, note: string): ListingReview {
    const observations = review.observations.map(item => item.source === "photo" && item.field === field
        ? { ...item, ...(value && { value }), evidence: note, relation: "conflicts" as const } : item);
    return { ...review, observations, verdict: "conflicting-evidence", identityStatus: "conflicting", identityTriage: "rejected", eligibleForComparison: false, summary: note, warnings: [note], remainingQuestions: [] };
}
/** Whether the strong grade came from every photo the copy has, as far as one look can hold them. */
export const sawEveryPhoto = ({ photos, strongGradePhotos = [] }: ListingReview) =>
    strongGradePhotos.length >= 2 + MAX_CLOSE_UPS || photos.every(photo => strongGradePhotos.includes(photo.index));
/** Grade one checked copy again with the strong grader, charged to its search. Null when no grade came back. A copy whose printed
 * number isn't the searched one comes back as another card. With `everyPhoto`, a copy graded from its front and back only is
 * graded again from all its photos: a crease often shows in just one of them. */
export function createStrongGrader(overrides: Partial<typeof live> = {}, everyPhoto = false) {
    const deps = { ...live, ...overrides };
    return async (searchId: string, listingId: string, signal: AbortSignal): Promise<ListingReview | null> => {
        const saved = await deps.read(searchId, listingId);
        if (!saved || !confirmedCard(saved.review, saved.criteria)) {
            console.warn("strong-grade-missing", { searchId, listingId, status: saved ? "not-confirmed" : "not-saved", verdict: saved?.review.verdict, stage: saved?.review.reviewStage });
            return null;
        }
        const before = saved.review.strongGrade ? saved.review.photoAssessment ?? saved.review.conditionAssessment : undefined;
        if (before && (!everyPhoto || saved.review.cautiousGrade || sawEveryPhoto(saved.review))) return saved.review;
        const ungraded = (status: string, problems: string[] = []) => {
            console.warn("strong-grade-missing", { searchId, listingId, status, problems });
            return null;
        };
        try {
            const { assessment, read, cropped, photos, status, problems, numbers = [] } = await strongLook(saved.review, searchId, signal, deps, everyPhoto);
            // A listing with one photo has no second side to send, which settles its condition. Other photos that didn't load may load next time.
            if (!assessment && (before || status === MIXED_PHOTOS || status === "no-photo" && saved.review.photos.length > 1 || showsNoSingleCard(problems))) return ungraded(status, problems);
            // An extra photo that only made the grader less sure takes nothing away from the grade it gave before.
            if (before && assessment && assessment.confidence === "low" && !(assessment.condition && before.condition && worseThan(assessment.condition, before.condition))) return null;
            const wanted = saved.criteria.number ?? saved.review.resolvedCriteria?.number;
            const otherHp = async (hps: number[], number: string) => {
                const card = await deps.printing(saved.criteria.name, number, signal).catch(() => { signal.throwIfAborted(); return undefined; });
                const others = card?.hp ? hps.filter(hp => hp !== card.hp) : [], said = titleHp(saved.review.listingSnapshot?.title ?? "");
                if (others.length * 2 <= hps.length) return null;
                // Two readings that differ from each other prove nothing.
                const proven = others.find((hp, i) => hp === said || others.indexOf(hp) !== i);
                return { read: proven ?? others[0]!, printed: card!.hp!, sure: proven !== undefined };
            };
            if (wanted && normalizeCardNumber(wanted)?.number != null) {
                const plain = (number: string) => promoNumber(number, saved.criteria.set ?? saved.review.resolvedCriteria?.set ?? "");
                const hps: number[] = [];
                let { agrees, printed, enlarged } = await numberAgrees(saved.review, wanted, numbers.map(plain), photos, async url => {
                    const { number, hp } = await charged(searchId, listingId, () => deps.marks(url, signal));
                    if (hp) hps.push(hp);
                    return number && plain(number);
                });
                // One enlarged reading alone, of a number that no card of this name has, is a misreading: Mewtwo ex 101/109, dark on dark, as 006/165.
                if (!agrees && printed && !numbers.length && enlarged?.length === 1 && normalizeCardNumber(printed)?.total != null) {
                    const [card, other] = await Promise.all([wanted, printed].map(number => deps.printing(saved.criteria.name, number, signal))).catch(() => { signal.throwIfAborted(); return []; });
                    if (card && !other) { agrees = true; enlarged = []; printed = undefined; }
                }
                if (printed || !numbers.length) console.info("strong-grade-number", { searchId, listingId, wanted, numbers, enlarged, printed, agrees });
                // The number looks right only in an enlarged photo, which can be a guess. Another HP than the card's says it is another card, when
                // the title or a second photo has the same. A single reading of it leaves the copy unproven.
                const strange = agrees && !numbers.length && hps.length ? await otherHp(hps, wanted) : null;
                if (strange) {
                    console.info("strong-grade-hp", { searchId, listingId, wanted, ...strange });
                    if (!strange.sure) return ungraded("hp-differs");
                    return await deps.save(searchId, saved.criteria, anotherCard(saved.review, "number", null, `The card in the photo has ${strange.read} HP, and this card has ${strange.printed}.`));
                }
                // The catalog's one finish or set stood in for what the photos or the seller say. That holds only with a number read without the title.
                const assumed = saved.review.observations.some(item => item.supersededByCatalog) ||
                    saved.review.resolvedIdentity?.some(item => item.field === "set" && item.source === "catalog" && item.sellerCorrections.length > 0);
                if (assumed && !numbers.length && !enlarged?.length) return ungraded("number-unread");
                // Beside a blurred symbol, a bare 58 isn't the 58/102 the title names either.
                const whole = (number: string) => normalizeCardNumber(wanted)?.total == null || normalizeCardNumber(number)?.total != null;
                if (blurredFoot(saved.review) && ![...numbers, ...enlarged ?? []].some(whole)) return ungraded("number-unread");
                if (!agrees && printed) return await deps.save(searchId, saved.criteria, anotherCard(saved.review, "number", printed, `The number printed on this card is ${printed}.`));
            }
            // The same card is often sold as a holo and as a reverse holo, or as an ordinary card and a reverse holo, and the full check can mix them up.
            const finish = saved.criteria.finish;
            if (wanted && isFoilFinish(finish)) {
                let seen: FoilFinish | "non-holo" | null = null;
                try {
                    const card = await deps.printing(saved.criteria.name, wanted, signal), plainOrReverse = finish === "reverse-holo" && soldPlainOrReverse(card);
                    const mark = reverseMark(saved.criteria.set || card?.set || "", normalizeCardNumber(wanted)?.number, card);
                    const fronts = frontUrls(saved.review, "finish", photos);
                    if (mark) {
                        // The listing's first photo is nearly always the front, and neither the grade nor the notes need to name it.
                        const reverse = await reverseInPhotos([...new Set([...fronts.slice(0, 1), ...saved.review.photos.slice(0, 1).map(photo => photo.url), ...fronts])], url => charged(searchId, listingId, () => deps.mark(url, mark, signal)));
                        seen = reverse === null ? null : reverse ? "reverse-holo" : finish === "holo" || card?.finishes.includes("holo") ? "holo" : "non-holo";
                    } else if (plainOrReverse || soldInBothFoils(card)) for (const url of fronts.slice(0, FOIL_PHOTOS)) {
                        const plain = plainOrReverse ? await charged(searchId, listingId, () => deps.plain(url, signal)) : null;
                        seen = !plainOrReverse ? await charged(searchId, listingId, () => deps.foil(url, signal)) : plain === null ? null : plain ? "non-holo" : "reverse-holo";
                        if (seen) break;
                    }
                } catch (error) {
                    // The grade is paid for and stands without this look. Only broken accounting stops the work.
                    signal.throwIfAborted();
                    if (aiSpendingFailure(error)?.code === "AI_ACCOUNTING") throw error;
                    console.warn("strong-grade-foil-failed", { searchId, listingId, error: error instanceof Error ? error.name : "unknown" });
                }
                console.info("strong-grade-foil", { searchId, listingId, wanted: finish, seen });
                if (seen && seen !== finish) return await deps.save(searchId, saved.criteria, anotherCard(saved.review, "finish", seen,
                    seen === "holo" ? "Holo: this is not the reverse holo." : seen === "non-holo" ? "Non-holo: this card has no foil." : "Reverse holo: this is not the holo."));
            }
            const strong = assessment && { ...withStrongGrade(saved.review, saved.criteria, assessment, photos, read, cropped), strongGradePhotos: [...photos] };
            if (strong?.conditionAssessment?.condition && recommendable(strong) && !hiddenInHolder(saved.review)) return await deps.save(searchId, saved.criteria, strong);
            if (before && !strong?.conditionAssessment?.condition) return ungraded("contradictory");
            const review = { ...withCautiousGrade(saved.review, saved.criteria, assessment, problems), strongGradePhotos: [...photos] };
            console.info("strong-grade-cautious", { searchId, listingId, status, problems, first: saved.review.conditionAssessment?.condition, strong: assessment?.condition, condition: review.conditionAssessment?.condition });
            return await deps.save(searchId, saved.criteria, review);
        } catch (error) {
            signal.throwIfAborted();
            // Without a strong grade the search still has its first ones. Broken accounting stops it, and at its cost limit no more are asked for.
            const guard = aiSpendingFailure(error);
            if (guard?.code === "AI_ACCOUNTING" || guard instanceof SearchCostLimitError) throw error;
            console.warn("strong-grade-failed", { searchId, error: error instanceof Error ? error.name : "unknown" });
            return null;
        }
    };
}
export const gradeStrongly = createStrongGrader();
/** The same grade, paid from the last cents a search keeps back for the copies it is about to show. */
export const gradeFromReserve: typeof gradeListingPhotos = (images, options) => gradeListingPhotos(images, { ...options, grade: bestDealGrader });
export const gradeEveryPhoto = createStrongGrader({ grade: gradeFromReserve }, true);
