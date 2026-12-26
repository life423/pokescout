import assert from "node:assert/strict";
import test from "node:test";
import type { SearchListing } from "../../shared/card-search.ts";
import { conditionAreas } from "../../shared/copy-evidence.ts";
import type { ConditionAssessment, ListingReview } from "../../shared/listing-review.ts";
import { evidence } from "../../server/history/record.ts";

const photo = (name: string, size = 1600) => `https://i.ebayimg.com/images/g/${name}/s-l${size}.jpg`;
type Finding = ConditionAssessment["findings"][number];
const finding = (area: Finding["area"], severity: Finding["severity"], detail: string, ...photoIndices: number[]): Finding => ({ area, severity, detail, photoIndices });
const assessment = (findings: Finding[], summary = "Clean front. Some glare on the holo. One soft corner.") => ({ condition: "near-mint", grade: 7, cgcGrade: 7, summary, confidence: "high", coverage: { front: true, back: true, surface: true }, findings }) as ConditionAssessment;
const listing = (more: Partial<SearchListing> = {}) => ({ id: "v1|1|0", title: "Blastoise 2/102", condition: null, image: photo("back", 225), images: [photo("back"), photo("corner"), photo("front")], sourceFingerprint: "same", ...more }) as SearchListing;
const review = (more: Partial<ListingReview>) => ({ sourceFingerprint: "same", photos: [{ index: 1, url: photo("front", 500) }, { index: 2, url: photo("back", 500) }, { index: 3, url: photo("corner", 500) }], ...more }) as ListingReview;

test("a saved copy keeps every photo, the front and back first, and what was found in them", () => {
    const { photos, notes } = evidence(listing(), review({ conditionAssessment: assessment([
        finding("front", "none-visible", "Sharp.", 1), finding("back", "minor", "Light wear.", 2), finding("corners", "minor", "One soft corner. A reflection hides another.", 3, 2)]) }));
    assert.deepEqual(photos, [{ url: photo("front"), caption: "Front" }, { url: photo("back"), caption: "Back" }, { url: photo("corner") }]);
    assert.deepEqual(notes, { summary: "Clean front. One soft corner.", warning: null, areas: [{ area: "corners", severity: "minor", note: "One soft corner.", photos: [1, 2] }] });
});

test("an area shows its worst finding, a tiny flaw before a clean one", () => {
    const worst = (...severities: Finding["severity"][]) => conditionAreas(assessment(severities.map(severity => finding("edges", severity, severity, 1))))[0]!.severity;
    assert.equal(worst("none-visible", "trace"), "trace");
    assert.equal(worst("trace", "major", "minor"), "major");
    assert.equal(worst("unassessable", "none-visible"), "none-visible");
    assert.deepEqual(conditionAreas(undefined), []);
});

test("a slab keeps its photos and its holder's warning, and a seller's own warning is kept too", () => {
    const slabLabel = { grader: "PSA", grade: "8", photoIndex: 3, finish: "holo", edition: "unlimited", holderWarning: "The holder is cracked." } as const;
    const slab = evidence(listing(), review({ slabLabel }));
    assert.equal(slab.photos![0]!.url, photo("corner"));
    assert.deepEqual(slab.notes, { summary: null, warning: "The holder is cracked.", areas: [] });
    assert.equal(evidence(listing({ title: "Blastoise 2/102 DMG" }), review({ conditionAssessment: assessment([]) })).notes!.warning, "Seller’s title says “DMG” (damaged).");
    assert.deepEqual(evidence(listing({ image: null, images: [] }), undefined), {});
});

test("photos that aren't the seller's own on eBay, or are from an earlier version of the listing, are left out", () => {
    const { photos } = evidence(listing({ images: [photo("front"), "https://example.com/x.jpg"], image: null }), review({ sourceFingerprint: "older" }));
    assert.deepEqual(photos, [{ url: photo("front") }]);
});
