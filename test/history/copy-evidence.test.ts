import assert from "node:assert/strict";
import test from "node:test";
import type { SearchListing } from "../../shared/card-search.ts";
import { conditionAreas, conditionSummary, settledText } from "../../shared/copy-evidence.ts";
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

test("the page says what the photos show, and leaves out what our check couldn't settle", () => {
    // Koga's Beedrill 9/132, December 26: the best pick's notes ended with a line that "is not confirmed as damage".
    for (const [said, shown] of [
        ["Sharp corners and a clean-looking holo, with light whitening along the back right edge. The fine line on the front bottom border is clear in only one view and is not confirmed as damage.", "Sharp corners and a clean-looking holo, with light whitening along the back right edge."],
        ["No holo scratches are confirmed; a fine curved line on the lower yellow border is clear only in photo 4.", "A fine curved line on the lower yellow border is visible in photo 4."],
        ["Fine lines on the holo are visible from only one angle.", "Fine lines on the holo are visible from one angle."],
        ["Corners look sharp overall, though fine wear is difficult to rule out; the front appears slightly off-center.", "Corners look sharp overall; the front appears slightly off-center."],
        ["No crease is visible; the holder limits fine inspection. Front centering appears slightly uneven.", "No crease is visible. Front centering appears slightly uneven."],
        // What a buyer needs to know stays: found wear, a possible crease, and several copies for sale.
        ["Back edge whitening limits both grades.", "Back edge whitening limits both grades."],
        ["A possible crease crosses the lower corner.", "A possible crease crosses the lower corner."],
        ["A crease is visible despite glare.", "A crease is visible despite glare."],
        ["A crease is visible through glare and is not just a reflection.", "A crease is visible through glare and is not just a reflection."],
        ["No scratches are visible and a crease crosses the corner under the glare.", "No scratches are visible and a crease crosses the corner under the glare."],
        ["A line might be a crease, but glare makes it impossible to tell.", "A line might be a crease."],
        // A denied crease says nothing once the glare is left out.
        ["No crease is visible, but glare crosses the holo.", "No crease is visible."],
        ["Sharp corners. No scratches, dents or creases are visible through the glare.", "Sharp corners."],
        ["Sharp corners. A crease is not visible under the glare.", "Sharp corners."],
        ["The seller has several of these, so the one you get may not be the one in the photos.", "The seller has several of these, so the one you get may not be the one in the photos."],
    ] as const) assert.equal(settledText(said), shown);
});

test("a note with nothing settled left falls back to the wear we graded, and an ungraded copy keeps its reason", () => {
    const note = (area: "edges" | "centering", severity: Finding["severity"], detail: string) => conditionAreas(assessment([finding(area, severity, detail, 1)]))[0]!.note;
    assert.equal(note("edges", "minor", "Slight edge wear is possible near the lower border."), "Light wear.");
    assert.equal(note("edges", "none-visible", "No confirmed whitening."), "No wear shows in the photos.");
    assert.equal(note("centering", "minor", "The angle limits precision."), "Slightly off center.");
    // The crease keeps its own words beside its photo.
    const crease = "A crease is visible through glare and is not just a reflection.";
    assert.deepEqual(conditionAreas(assessment([finding("surface", "moderate", crease, 4)])), [{ area: "surface", severity: "moderate", photoIndices: [4], note: crease }]);
    assert.equal(conditionSummary(assessment([], crease)), crease);
    const doubtful = { ...assessment([]), summary: "The holder limits inspection." };
    assert.equal(conditionSummary({ ...doubtful, condition: "near-mint" }), "Graded from the seller's photos.");
    assert.equal(conditionSummary({ ...doubtful, condition: null }), "The holder limits inspection.");
    const { summary: _, ...older } = doubtful;
    assert.equal(conditionSummary({ ...older, condition: "near-mint" } as ConditionAssessment), "", "an older saved check may have none");
});
