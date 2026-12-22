import type { SearchListing } from "../../shared/card-search.ts";
import type { ConditionAssessment } from "../../shared/listing-review.ts";
import type { InspectedArea } from "./search-progress-view.ts";
import type { SearchPlan } from "../../shared/search-plan.ts";
import { excludedReview, type ReviewEntry } from "../../shared/search-pipeline.ts";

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

const TITLE_BREAK = " · ";
/** The search box's words for an identified card: name, set, number, then year, edition and finish.
 * Display only. The search itself still runs on the separate fields. */
export function cardTitle(card: { name: string; set?: string; number?: string }, year: number | null | undefined, ...details: (string | false)[]): string {
    // A set named for its year already says it, and a request may state only one year.
    const shownYear = year && !/\b(?:19|20)\d{2}\b/.test(`${card.name} ${card.set ?? ""}`) && String(year);
    return [card.name, card.set, card.number, [shownYear, ...details].filter(Boolean).join(" ")].filter(Boolean).join(TITLE_BREAK);
}
const titlePart = (text: string, value: string) => Boolean(value) && text.split(TITLE_BREAK).slice(1).some(part => part.trim() === value);
/** The set and number still standing whole in an edited title. One that was changed or deleted is gone. */
export function keptTitleParts(text: string, parts: { set: string; number: string }) {
    return { set: titlePart(text, parts.set) ? parts.set : "", number: titlePart(text, parts.number) ? parts.number : "" };
}
/** The words to interpret. A set and number kept from the title already travel as fields. Repeating them
 * as free text misreads names like "Paldean Fates" or "Mega Evolution" as part of the card's own name. */
export function withoutTitleParts(text: string, parts: { set: string; number: string }): string {
    return text.split(TITLE_BREAK).filter((part, index) => !index || part.trim() !== parts.set && part.trim() !== parts.number).join(TITLE_BREAK);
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
export const SEVERITY_LABEL = { "none-visible": "Clean", minor: "Minor wear", moderate: "Moderate wear", major: "Heavy wear", unassessable: "Not visible" } as const;
const SEVERITY_ORDER = ["none-visible", "unassessable", "minor", "moderate", "major"] as const;
/** The worst AI finding for each area the inspection lens shows, in plain words. */
function lensFindings(assessment: ConditionAssessment): Partial<Record<InspectedArea, string>> {
    const worst: Partial<Record<InspectedArea, ConditionAssessment["findings"][number]["severity"]>> = {};
    for (const { area, severity } of assessment.findings) if (area !== "front" && area !== "back") {
        const current = worst[area];
        if (!current || SEVERITY_ORDER.indexOf(severity) > SEVERITY_ORDER.indexOf(current)) worst[area] = severity;
    }
    return Object.fromEntries(Object.entries(worst).map(([area, severity]) => [area, SEVERITY_LABEL[severity!]]));
}
/** Display only: the progress strip's state and its calm one-line reason for one checked listing. */
export function photoCheckNote(entry: ReviewEntry): { verdict: "pass" | "fail" | "unchecked"; note: string; findings?: Partial<Record<InspectedArea, string>> } {
    const review = entry.result;
    if (!review || review.analysisOutcome === "invalid-response" || review.analysisOutcome === "no-usable-photos") return { verdict: "unchecked", note: "Skipped" };
    if (review.conditionStatus === "not-required") {
        const label = review.slabLabel;
        return label && review.eligibleForComparison ? { verdict: "pass", note: `${label.grader} ${label.grade}` }
            : { verdict: "fail", note: review.warnings[0] ?? "Outside your search" };
    }
    if (!excludedReview(review)) {
        if (review.identityStatus === "unresolved" || review.conditionStatus === "insufficient-evidence" ||
            review.conditionStatus === "failed" || review.reviewStage === "condition" && review.eligibleForComparison === false)
            return { verdict: "unchecked", note: "Not confirmed" };
        const assessment = review.conditionAssessment, condition = assessment?.condition;
        return { verdict: "pass", note: condition ? `AI condition: ${condition[0]!.toUpperCase()}${condition.slice(1).replace(/-/g, " ")}` : "Your card",
            ...assessment?.findings?.length && { findings: lensFindings(assessment) } };
    }
    const reprint = review.printingAssessment?.release === "celebrations" ||
        review.printingAssessment?.observations.some(item => item.feature === "anniversary-mark" && item.value === "present");
    const note = review.preflightExcluded ? "Doesn't fit your search"
        : reprint ? "Anniversary reprint"
        : review.printingStatus === "conflicting" ? "Different printing" : "Different card";
    return { verdict: "fail", note };
}
