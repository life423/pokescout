import { needsReverseLabel } from "../../../shared/deals.ts";
import type { CardSearchRequest } from "../../../shared/card-search.ts";
import type { IdentityField, ListingReview } from "../../../shared/listing-review.ts";
import { compareCardNumbers } from "../../../shared/card-number.ts";
import { photographedEdition } from "../listing-printing.ts";
import type { LabelView } from "./certificate.ts";
import { labelEdition, mentionsQualifier, readLabelText, type SlabStatus } from "./label-read.ts";

function labelConflict(label: NonNullable<ListingReview["slabLabel"]>, views: LabelView[]) {
    for (const view of views) {
        const { grader, grade, qualified, conflicting } = readLabelText(view.text);
        const edition = labelEdition(view.text);
        if (edition && edition !== label.edition) return "The photographed label shows a different edition.";
        if (qualified) return "The label has a qualifier or premium designation.";
        if (grader && grader !== label.grader) return "The photographed label shows a different grading company.";
        if (conflicting || grade && grade !== label.grade) return "The recorded grade disagrees with the photographed label.";
    }
}
const concerns: Record<Exclude<SlabStatus, "standard">, string> = {
    unreadable: "The grading label is unclear in the seller photos.",
    qualified: "This label has a qualifier or a nonstandard grade.",
    premium: "This premium label needs a separate price comparison.",
    "damaged-holder": "The holder appears damaged or opened.",
    "different-copy": "The photos do not show a single consistent graded copy.",
    ungraded: "The photos show an ungraded card.",
};

/** The printed grade is usable only when the same label shows both company and score.
 * Each failure is a rejection on positive proof, or unsure (review.labelUnsure)
 * when the photos only left something unsettled. */
export function checkSlab(review: ListingReview, status: SlabStatus, criteria: Required<CardSearchRequest>, views: LabelView[]) {
    delete review.labelUnsure;
    const problem = (message: string, unsure?: ListingReview["labelUnsure"]) => {
        if (unsure) review.labelUnsure = unsure;
        review.eligibleForComparison = false;
        review.remainingQuestions = review.warnings = [...new Set([message, ...review.warnings])];
        review.summary = message;
    };
    review.limitations = "A photographed label cannot establish authenticity or verify the certificate with the grader.";
    // Low grades are often called qualified ("PR 1") with no qualifier on the label. Without one in the transcript that is a doubt, not proof.
    const unquoted = status === "qualified" && views.some(view => view.text) &&
        !mentionsQualifier([...views.map(view => view.text), ...review.observations.flatMap(item => item.source === "photo" && item.field === "grade" ? [item.value, item.evidence] : [])]);
    if (status !== "standard") return problem(concerns[status], status === "unreadable" || unquoted ? "label" : undefined);
    const field = (key: IdentityField) => review.resolvedIdentity?.find(item => item.field === key);
    const company = field("grader"), score = field("grade"), grader = criteria.grader;
    const samePhoto = (index: number) => company?.photoIndices.includes(index) && score?.photoIndices.includes(index) &&
        review.photos.some(photo => photo.index === index);
    const view = views.filter(view => samePhoto(view.photoIndex) && view.text)
        .sort((a, b) => Number(Boolean(labelEdition(b.text))) - Number(Boolean(labelEdition(a.text))) || b.text.length - a.text.length)[0];
    const photoIndex = view?.photoIndex ?? (!views.length ? company?.photoIndices.find(samePhoto) : undefined);
    if (!photoIndex || company?.source !== "photo" || score?.source !== "photo" || grader === "raw" ||
        company.value !== grader || score.value !== criteria.grade)
        return problem(company && score && photoIndex ? `The label shows ${company.value} ${score.value}. You requested ${grader} ${criteria.grade}.`
            : "The same label must show the requested grader and grade.", company && score && photoIndex ? undefined : "label");
    const language = field("language"), number = field("number");
    if (language?.source === "photo" && language.value.trim().toLowerCase() !== "english")
        return problem(`The photos show ${language.value} text. This search compares English copies.`);
    if (number?.source === "photo" && criteria.number && compareCardNumbers(number.value, criteria.number) === false)
        return problem(`The photos show card ${number.value}. You requested ${criteria.number}.`);
    // Respect the resolved photo facts. A partial second view is not evidence
    // of a different edition. Only use the printing fallback for missing facts.
    const finish = field("finish")?.value, resolved = field("edition");
    const edition = resolved?.source === "photo" ? labelEdition(resolved.value) : photographedEdition(review);
    if (!field("set") || field("language")?.value.trim().toLowerCase() !== "english" ||
        !edition || criteria.edition !== "any" && edition !== criteria.edition ||
        finish !== "holo" && finish !== "non-holo" && finish !== "reverse-holo" ||
        criteria.finish !== "any" && finish !== criteria.finish)
        return problem("The photos do not establish the requested English printing, finish and edition.",
            // A different edition or finish that the photos show is proof; a missing one is not.
            review.printingStatus === "conflicting" || edition && criteria.edition !== "any" && edition !== criteria.edition ||
            finish && criteria.finish !== "any" && finish !== criteria.finish ? undefined : "printing");
    const label = { grader, grade: score.value, photoIndex, finish, edition,
        ...(view && { text: view.text, editionLine: view.editionLine }) } satisfies NonNullable<ListingReview["slabLabel"]>;
    const conflict = labelConflict(label, views);
    if (conflict) return problem(conflict);
    if (needsReverseLabel(criteria.set || field("set")!.value, label))
        return problem("The CGC label does not confirm a reverse holo finish.", "label");
    review.slabLabel = label;
    // A label whose card number went unread hasn't named another card.
    if (criteria.number && !number && !review.eligibleForComparison) review.labelUnsure = "label";
}
