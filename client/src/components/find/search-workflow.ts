import { assessedSides } from "../../../../shared/deals.ts";
import type { SearchListing } from "../../../../shared/card-search.ts";
import { CONDITION_OUTSIDE_SEARCH, PRICE_OUTSIDE_SEARCH, type ConditionAssessment, type ListingReview } from "../../../../shared/listing-review.ts";
import type { InspectedArea } from "./search-progress-view.ts";
import { plainText } from "../../../../shared/text.ts";
import type { SearchPlan } from "../../../../shared/search-plan.ts";
import { excludedReview, type ReviewEntry } from "../../../../shared/search-pipeline.ts";

export function sellerFeedbackNote(seller: SearchListing["seller"]) {
    if (seller?.feedbackPercentage == null || seller.feedbackScore == null) return "Seller feedback unavailable";
    if (seller.feedbackPercentage < 98) return "Check recent negative feedback";
    return seller.feedbackScore <= 25 ? "Limited feedback history" : null;
}

/** Reinterpret the original intent while the selected identity is unchanged.
 * The form displays a normalized name after interpretation; using that name
 * alone on a repeat would silently discard an explicitly requested year.
 * Set and number remain explicit overrides, including a chosen catalog entry.
 */
export function interpretationText(intent: { input: string; name: string } | null, currentName: string): string {
    const normalize = (value: string | undefined) => (value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
    return intent && normalize(currentName) === normalize(intent.name) ? intent.input : currentName.trim();
}

/** One line with plain spaces, so a copied title pastes cleanly. */
const plainLine = (text: string) => text.replace(/[\u200b-\u200d\u2060\ufeff]/g, "").replace(/\s+/g, " ").trim();
/** The search box's words for an identified card: name, set, number, then year, edition and finish.
 * Display only. The search itself still runs on the separate fields. */
export function cardTitle(card: { name: string; set?: string; number?: string }, year: number | null | undefined, ...details: (string | false)[]): string {
    // A set named for its year already says it, and a request may state only one year.
    const shownYear = year && !/\b(?:19|20)\d{2}\b/.test(`${card.name} ${card.set ?? ""}`) && String(year);
    return plainLine([card.name, card.set, card.number, shownYear, ...details].filter(Boolean).join(" "));
}
/** What may follow a set's name without being more of it: "Base Set 4/102", but not "Base Set 2". */
const AFTER_SET = /^(?:$|#|\S*\d\S*\/|(?:(?:19|20)\d{2}|1st|first|shadowless|unlimited|holo|reverse|non-holo|psa|cgc|bgs)(?:\s|$))/i;
/** Find the set and number still standing whole in an edited title. A changed or deleted one comes back empty.
 * `rest` is the words left to interpret. Kept parts travel as fields: as free text, a set like "Paldean Fates"
 * or "Mega Evolution" is misread as part of the card's own name. A set named for its year leaves that year behind,
 * so the request still states it and a different year typed beside it is still questioned. */
export function splitTitle(text: string, parts: { set: string; number: string }): { set: string; number: string; rest: string } {
    parts = { set: plainLine(parts.set), number: plainLine(parts.number) };
    let rest = ` ${plainLine(text)} `, set = "", number = "";
    const cut = (at: number, value: string, keep = "") => { rest = `${rest.slice(0, at)} ${keep && `${keep} `}${rest.slice(at + value.length + 2)}`; };
    // The card's name comes first, so a set or number never starts the title.
    const find = (value: string) => value && rest.trimStart().indexOf(`${value} `) ? rest.lastIndexOf(` ${value} `) : -1;
    const setAt = find(parts.set);
    if (setAt > 0) {
        const after = rest.slice(setAt + parts.set.length + 2);
        const numberNext = Boolean(parts.number) && after.startsWith(`${parts.number} `);
        if (numberNext || AFTER_SET.test(after.trim())) {
            set = parts.set;
            // A short number is only trusted here. Elsewhere it could be a grade.
            if (numberNext) { number = parts.number; cut(setAt + parts.set.length + 1, number); }
            const years = new Set(set.match(/\b(?:19|20)\d{2}\b/g));
            cut(setAt, set, years.size === 1 ? [...years][0] : "");
        }
    }
    const numberAt = !number && parts.number.includes("/") ? find(parts.number) : -1;
    if (numberAt > 0) { number = parts.number; cut(numberAt, number); }
    return { set, number, rest: plainLine(rest) };
}

/** Artwork belongs to the resolved identity, never to subsequently edited fields. */
export function selectedReference(plan: SearchPlan | null, id: string | null, fields: { name: string; number: string; set: string }) {
    const normalize = (value: string | undefined) => (value ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
    if (!plan || !id || ["name", "number", "set"].some(key => normalize(fields[key as keyof typeof fields]) !== normalize(plan.criteria[key as "name" | "number" | "set"]))) return null;
    return plan.choices.find(card => card.catalogId === id) ?? null;
}

/** A verified graded offer can answer questions while other labels are pending. */
export function listingChatReady(listing: SearchListing, entry: ReviewEntry | undefined, busy: boolean) {
    const report = entry?.result;
    return Boolean(report?.sourceFingerprint && report.listingId === listing.id && report.sourceFingerprint === listing.sourceFingerprint &&
        (!busy || entry?.offerChecked && report.slabLabel && report.eligibleForComparison));
}
export const SEVERITY_LABEL = { "none-visible": "Clean", trace: "Tiny flaw", minor: "Minor wear", moderate: "Moderate wear", major: "Heavy wear", unassessable: "Not visible" } as const;
const SEVERITY_ORDER = ["none-visible", "unassessable", "trace", "minor", "moderate", "major"] as const;
/** The worst AI finding for each area the inspection lens shows, in plain words. */
function lensFindings(assessment: ConditionAssessment): Partial<Record<InspectedArea, string>> {
    const worst: Partial<Record<InspectedArea, ConditionAssessment["findings"][number]["severity"]>> = {};
    for (const { area, severity } of assessment.findings) if (area !== "front" && area !== "back") {
        const current = worst[area];
        if (!current || SEVERITY_ORDER.indexOf(severity) > SEVERITY_ORDER.indexOf(current)) worst[area] = severity;
    }
    return Object.fromEntries(Object.entries(worst).map(([area, severity]) => [area, SEVERITY_LABEL[severity!]]));
}
/** Copies that match so far, and how many of those have had their full check. Both count the same copies, so a copy
 * the full check rules out leaves both and the second can never pass the first. */
export function checkCounts(reviews: ListingReview[]): { matched: number; assessed: number } {
    const matching = reviews.filter(review => review.analysisOutcome === "assessed" && !excludedReview(review) &&
        review.printingStatus !== "conflicting" && (review.identityTriage === "plausible" || review.identityStatus === "confirmed"));
    return { matched: matching.length, assessed: matching.filter(review => review.reviewStage === "condition").length };
}
/** What the photos leave out, for a copy whose full check could not settle it. It names the listing's gap and never calls the copy a wrong card. */
function photoGap(review: ListingReview): string {
    if (review.refreshedTerms && review.refreshedTerms.availability !== "ACTIVE") return "No longer for sale";
    if (review.warnings?.includes(PRICE_OUTSIDE_SEARCH)) return "Outside your price range";
    const open = review.unresolvedFields ?? [];
    if (review.identityStatus === "unresolved" || open.length) return open.includes("number") || open.includes("name") ? "Card front hidden"
        : open.includes("finish") ? "Finish hidden" : "Printing marks hidden";
    if (review.conditionStatus === "complete") return "Needs more photos";
    const hidden = (area: string) => review.conditionAssessment?.findings?.some(item => item.area === area && item.severity === "unassessable");
    return hidden("corners") && hidden("edges") ? "Edges hidden" : "Wear hidden in photos";
}
const NAME_FILLER = new Set(("pokemon tcg trading card game single wotc wizards nintendo english psa cgc bgs base set holo holofoil foil non rare common uncommon " +
    "1st first edition ed shadowless unlimited gem mint mt nm graded slab the").split(" "));
/** Whether the seller names another card. "Pokemon Growlithe" and "Growlithe 28/102" both name Growlithe; "Dark Raichu" isn't Raichu. */
export function differsFromName(claim: string, identified: string): boolean {
    const name = plainText(identified), words = ` ${plainText(claim)} `;
    if (!name || !words.includes(` ${name} `)) return true;
    return words.replace(` ${name} `, " ").split(" ").some(word => word && !NAME_FILLER.has(word) && !/^\d+$/.test(word));
}

/** The server's full reason for ruling a slab out, as the few words that fit under its photo. */
const RULED_OUT_LABELS: [RegExp, string][] = [
    [/anniversary logo/i, "Anniversary reprint"], [/not printed in English|isn't in English|^The photos show \S+ text/i, "Not in English"],
    [/^The label shows grade (\d+(?:\.\d)?)/, "Grade $1"], [/^The label shows (\S{1,8} \d+(?:\.\d)?)\. You/, "$1"], [/^The label shows (\S{1,8})\. You/, "$1 slab"],
    [/ungraded card/i, "Not graded"], [/not show a single|single consistent/i, "Not a single card"],
    [/^The title names .*different product/i, "Different product"], [/feedback/i, "Seller under 95%"],
    [/^The card is numbered|^The photos show card|different card/i, "Different card"], [/different grading company/i, "Different grader"],
    [/qualifier|premium/i, "Special label"], [/holder|case/i, "Damaged holder"], [/certificate/i, "Wrong certificate"],
    [/no longer available/i, "No longer for sale"], [/quote shipping/i, "Can't ship to you"], [/price range/i, "Outside price range"],
    [/edition|printing|release/i, "Different printing"],
];
/** What the photos left out, for a slab whose second look couldn't settle it either. */
const LABEL_GAPS = { label: "Label hidden", printing: "Printing marks hidden", photos: "Photos don't match" } as const;
function ruledOutLabel(reason = "", edition?: string): string {
    for (const [pattern, label] of RULED_OUT_LABELS) {
        const match = pattern.exec(reason);
        if (match) return label === "Different printing" && edition ? edition : label.replace("$1", match[1] ?? "");
    }
    return "Doesn't fit your search";
}
function photographedEdition(review: ListingReview): string | undefined {
    const value = review.resolvedIdentity?.find(item => item.field === "edition" && item.source === "photo")?.value ?? "";
    return /shadowless/i.test(value) ? "Shadowless" : /unlimited/i.test(value) ? "Unlimited" : /1st|first/i.test(value) ? "1st Edition" : undefined;
}
/** Display only: the progress strip's state and its calm one-line reason for one checked listing. */
export function photoCheckNote(entry: ReviewEntry): { verdict: "pass" | "fail" | "unchecked" | "left"; note?: string; condition?: string; findings?: Partial<Record<InspectedArea, string>> } {
    const review = entry.result;
    if (entry.otherCard && !review) return { verdict: "fail", note: /isn't in English/.test(entry.error ?? "") ? "Not in English" : "Different card" };
    // A slab Find set aside on purpose was decided, not skipped.
    if (entry.screened && !review) return { verdict: "fail", note: ruledOutLabel(entry.error) };
    // The check ended without an answer, which says nothing about the copy, so it leaves the row without a word.
    if (entry.unresolvedStage || !review || review.analysisOutcome === "invalid-response" || review.analysisOutcome === "no-usable-photos") return { verdict: "left" };
    if (review.conditionStatus === "not-required") {
        const label = review.slabLabel;
        return label && review.eligibleForComparison ? { verdict: "pass", note: `${label.grader} ${label.grade}` }
            : { verdict: "fail", note: review.labelUnsure ? LABEL_GAPS[review.labelUnsure] : ruledOutLabel(review.warnings[0], photographedEdition(review)) };
    }
    if (!excludedReview(review)) {
        if (review.identityStatus === "confirmed" && review.conditionStatus === "complete" && review.warnings?.includes(CONDITION_OUTSIDE_SEARCH))
            return { verdict: "fail", note: "Different condition" };
        // The first look reads one photo, so what it leaves open is the full check's job, not a verdict.
        if (review.reviewStage === "identity" && review.identityStatus === "unresolved") return { verdict: "unchecked", note: "Full check next" };
        // A copy that passed every check and only lacks a delivery cost is kept, with its item price.
        if (review.identityStatus === "unresolved" || review.conditionStatus === "insufficient-evidence" || review.conditionStatus === "failed" ||
            review.reviewStage === "condition" && review.eligibleForComparison === false && !review.awaitingDelivery)
            return { verdict: "unchecked", note: photoGap(review) };
        const assessment = review.conditionAssessment, condition = assessment?.condition;
        if (assessment || review.reviewStage === "condition") {
            const sides = assessedSides(review);
            if (!sides.back) return { verdict: "unchecked", note: assessment?.findings?.some(f => f.area === "back") ? "Back not clear" : "Back not shown" };
            if (!sides.front) return { verdict: "unchecked", note: "Front not clear" };
        }
        return { verdict: "pass", note: condition ? `AI condition: ${condition[0]!.toUpperCase()}${condition.slice(1).replace(/-/g, " ")}` : "Your card",
            ...condition && { condition }, ...assessment?.findings?.length && { findings: lensFindings(assessment) } };
    }
    const reprint = review.printingAssessment?.release === "celebrations" ||
        review.printingAssessment?.observations.some(item => item.feature === "anniversary-mark" && item.value === "present");
    const note = review.preflightExcluded ? "Doesn't fit your search"
        : reprint ? "Anniversary reprint"
        : review.printingStatus === "conflicting" ? "Different printing" : "Different card";
    return { verdict: "fail", note };
}
