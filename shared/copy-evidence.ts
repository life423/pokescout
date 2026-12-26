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

/** Each area's worst finding, with every photo behind that area. */
export const conditionAreas = (assessment: ConditionAssessment | undefined): (AreaNote & { photoIndices: number[] })[] => AREAS.flatMap(area => {
    const rows = assessment?.findings.filter(finding => finding.area === area) ?? [];
    const worst = WORST_FIRST.map(severity => rows.find(row => row.severity === severity)).find(Boolean) ?? rows[0];
    return worst ? [{ area, severity: worst.severity, photoIndices: [...new Set(rows.flatMap(row => row.photoIndices))],
        note: worst.severity === "unassessable" ? `The ${area} could not be seen clearly in any photo.` : worst.detail.split(/(?<=[.!?])\s+/).filter(sentence => !GLARE.test(sentence)).join(" ") || worst.detail }] : [];
});
export const conditionSummary = ({ summary }: ConditionAssessment) => summary.split(/(?<=[.!?;])\s+/).filter(clause => !GLARE.test(clause)).join(" ").replace(/;$/, ".") || summary;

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
