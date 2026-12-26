import type { SearchListing } from "./card-search.ts";
import { SELLER_CREASE, sellerWarningText } from "./condition-wording.ts";
import { normalizedPhoto, sellerPhotoIdentity, sellerPhotoUrls } from "./listing-evidence.ts";
import type { ConditionAssessment, ListingReview } from "./listing-review.ts";

// What one copy's photos show and what our check found in them, in the order a buyer reads it. The open listing in
// Find and the same copy in Recent cards both read it from here.

type Finding = ConditionAssessment["findings"][number];
export type ConditionArea = Exclude<Finding["area"], "front" | "back">;
export interface AreaNote { area: ConditionArea; severity: Finding["severity"]; note: string }

const AREAS = ["corners", "edges", "surface", "centering"] as const, WORST_FIRST = ["major", "moderate", "minor", "trace", "none-visible"] as const;
const GLARE = /glare|reflection/i;
/** What our check couldn't settle stays in the saved report. The page says what the photos show. */
const DOUBT = new RegExp(["\\b(?:uncertain|unclear|inconclusive|ambiguous|possibl[ey]|(?:un)?assessable)\\b", "\\b(?:not?|nor|cannot|can[’']t|without|rather than)\\b[^.;]*\\bconfirm(?:ed)?\\b",
    "\\b(?:may|might|could)\\s+(?:also\\s+)?(?:be|have|affect|reflect|hide)\\b", "\\b(?:hard|difficult|cannot|can[’']t|unable|impossible)\\s+(?:to\\s+)?(?:be\\s+)?(?:fully\\s+)?(?:rule|distinguish|assess|see|confirm|judge|verify|tell|resolve)", "\\b(?:assessments?|inspection|details?|condition|estimates?)\\b[^.;]*\\b(?:is|are|be) (?:partly |somewhat )?limited\\b", "\\b(?:(?:do|does) not|doesn[’']t|don[’']t) (?:establish|confirm)\\b", "\\blimits? the check\\b", "\\b(?:may|might) (?:not be visible|show)\\b",
    "\\blimit(?:s|ed|ing)?\\b[^.;]*\\b(?:assessments?|inspection|details?|detection|visibility|view|certainty|precision|confidence|scrutiny)\\b", "\\b(?:obscur|prevent)\\w*"].join("|"), "i");
/** A crease or other damage, seen or only suspected, is worth knowing before buying, whatever else its sentence says. */
const DAMAGE_WORDS = String.raw`(?:creas|dent|tear|torn|rip|fold|bend|bent|stain|peel|water|ink|writing)\w*`, DAMAGE = new RegExp(String.raw`\b${DAMAGE_WORDS}`, "i"), NONE = /\b(?:no|not|without|nor)\b/i;
/** The damage a "no" belongs to: "no scratches, dents or creases", "a crease is not visible". It ends where the sentence says something new. */
const DENIED = new RegExp(String.raw`\b(?:no|not|without|nor)\s+(?:(?:show|have|an?|any|the)\s+){0,2}(?:(?!(?:an?|the|this|that|which|where|while|is|are|was|were|has|have|shows?|cross\w*|runs?|on|in|at|from|with|through|under)\b)[a-z'’/-]+,?\s+){0,10}${DAMAGE_WORDS}` +
    String.raw`|\b${DAMAGE_WORDS} (?:is|are|was|were) not (?:\w+ly )?(?:visible|seen|shown|present|evident|apparent|clear)\b`, "gi");
/** "A crease is visible through glare and is not just a reflection" is a crease. In a clause that is itself in doubt, any "no" counts. */
const seen = (clause: string) => DAMAGE.test(clause) && (!NONE.test(clause) || !DOUBT.test(clause) && DAMAGE.test(clause.replace(DENIED, "")));
const unsettled = (clause: string) => (GLARE.test(clause) || DOUBT.test(clause)) && !seen(clause);
/** The text without the clauses that only say what couldn't be seen, or "" when nothing else is left. */
export function settledText(text: string): string {
    const kept = text.split(/(?<=[.!?;])\s+/).flatMap(sentence => {
        const end = /[.!?;]$/.exec(sentence)?.[0] ?? "", parts = sentence.slice(0, sentence.length - end.length).split(/,\s+(?=(?:and|but|though|although|while)\b)/);
        const clear = parts.filter(part => !unsettled(part));
        if (!clear.length) return [];
        const said = clear.join(", ");
        return [(clear[0] === parts[0] ? said : said.replace(/^(?:and|but|though|although|while)\s+/, "")) + end];
    }).join(" ").replace(/;$/, ".").replace(/;(\s+[A-Z])/g, ".$1");
    return kept.replace(/\b(?:visible|clear) (?:only (in|from)|(in|from) only) /g, (_, only?: string, first?: string) => `visible ${only ?? first} `).replace(/(^|[.!?]\s+)([a-z])/g, (_, before: string, letter: string) => before + letter.toUpperCase());
}

/** What a finding comes to when its own words only say what was hard to see. */
const WEAR = { "none-visible": "No wear shows in the photos.", trace: "Very light wear.", minor: "Light wear.", moderate: "Clear wear.", major: "Heavy wear." } as const;
const OFF_CENTER = { ...WEAR, "none-visible": "The borders look even.", trace: "Very slightly off center.", minor: "Slightly off center.", moderate: "Clearly off center.", major: "Far off center." } as const;

/** Each area's worst finding, with every photo behind that area. */
export const conditionAreas = (assessment: ConditionAssessment | undefined): (AreaNote & { photoIndices: number[] })[] => AREAS.flatMap(area => {
    const rows = assessment?.findings.filter(finding => finding.area === area) ?? [];
    const worst = WORST_FIRST.map(severity => rows.find(row => row.severity === severity)).find(Boolean) ?? rows[0];
    return worst ? [{ area, severity: worst.severity, photoIndices: [...new Set(rows.flatMap(row => row.photoIndices))],
        note: worst.severity === "unassessable" ? `The ${area} could not be seen clearly in any photo.` : settledText(worst.detail) || (area === "centering" ? OFF_CENTER : WEAR)[worst.severity] }] : [];
});
/** A copy we couldn't grade keeps its summary whole: it says which photos are missing. */
export const conditionSummary = ({ summary, condition }: ConditionAssessment) => condition === null || !summary ? summary ?? "" : settledText(summary) || "Graded from the seller's photos.";

/** It also explains a copy its seller's word lowered: "Heavily played" beside a PSA 4 looks like a mistake without it. */
export const sellerCaution = (listing: Pick<SearchListing, "title" | "condition">, report: ListingReview | undefined, assessment: ConditionAssessment | undefined) => assessment?.condition
    ? (report?.photoAssessment || !["damaged", "heavily-played"].includes(assessment.condition)) && sellerWarningText(listing.title, listing.condition) || (assessment.summary.includes(SELLER_CREASE) ? SELLER_CREASE : null) : null;

/** The seller's photos: the front leads and the back follows, whatever order the seller put them in. */
export function copyPhotos(listing: Pick<SearchListing, "image" | "images" | "sourceFingerprint">, report: ListingReview | undefined, assessment: ConditionAssessment | undefined, slab: ListingReview["slabLabel"]) {
    const checked = report?.photos.filter(photo => sellerPhotoUrls([photo.url]).length) ?? [], same = report?.sourceFingerprint === listing.sourceFingerprint;
    const aliases = same && report?.sourceFingerprint ? report.duplicatePhotos ?? [] : [];
    const identity = (url: string) => sellerPhotoIdentity(url, aliases);
    const gallery = sellerPhotoUrls([...(listing.images ?? []), ...(same ? checked.map(photo => photo.url) : []), ...(listing.image ? [listing.image] : [])], aliases);
    const checkedUrl = (index?: number) => checked.find(photo => photo.index === index)?.url;
    const sides = (["front", "back"] as const).flatMap(area => {
        const wanted = checkedUrl(area === "front" && slab ? slab.photoIndex : assessment?.findings.find(finding => finding.area === area)?.photoIndices[0]);
        const url = wanted && gallery.find(photo => identity(photo) === identity(wanted));
        return url ? [{ url, caption: area === "front" ? "Front" : "Back" }] : [];
    }).filter((side, index, all) => all.findIndex(other => other.url === side.url) === index);
    const urls = [...sides.map(side => side.url), ...gallery.filter(photo => !sides.some(side => side.url === photo))];
    return { urls, checked, identity,
        /** By photo, as the gallery looks them up. One side alone says nothing the photo doesn't. */
        captions: (sides.length < 2 ? {} : Object.fromEntries(sides.map(side => [normalizedPhoto(side.url), side.caption]))) as Record<string, string>,
        /** The photos our check numbered, where they stand in `urls`. */
        places(indices: readonly number[]) {
            const found = new Set<number>();
            let missing = false;
            for (const index of indices) {
                const url = checkedUrl(index), place = url === undefined ? -1 : urls.findIndex(photo => identity(photo) === identity(url));
                if (place >= 0) found.add(place); else missing = true;
            }
            return { found: [...found].sort((a, b) => a - b), missing };
        } };
}
