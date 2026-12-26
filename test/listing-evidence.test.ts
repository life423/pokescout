import { test } from "node:test";
import assert from "node:assert/strict";
import { photoEvidenceKey, searchPhotosFitDetails, sellerPhotoUrls } from "../shared/listing-evidence.ts";

const photo = (id: string, size = 500) => `https://i.ebayimg.com/images/g/${id}/s-l${size}.jpg`;
test("photo identity ignores eBay resizing but preserves replacement, order and removal", () => {
    const images = [photo("front"), photo("back")];
    assert.equal(photoEvidenceKey(images), photoEvidenceKey([photo("front", 1600), photo("back", 1600)]));
    for (const changed of [[photo("other")], [...images].reverse(), [photo("front")]]) {
        assert.notEqual(photoEvidenceKey(images), photoEvidenceKey(changed));
    }
    assert.notEqual(photoEvidenceKey(["https://other.example/s-l500.jpg"]), photoEvidenceKey(["https://other.example/s-l1600.jpg"]));
});

test("legacy details permit a search subset only when the lead and every supplied photo agree", () => {
    const details = [photo("front", 1600), photo("back", 1600), photo("detail", 1600)];
    assert.equal(searchPhotosFitDetails([photo("front"), photo("back")], details), true);
    assert.equal(searchPhotosFitDetails([photo("new-front")], details), false);
    assert.equal(searchPhotosFitDetails([photo("back"), photo("front")], details), false);
    assert.equal(searchPhotosFitDetails([], details), false);
    assert.equal(searchPhotosFitDetails([], []), true);
});

test("every photo is shown at full size, also one our check didn't read", () => {
    // Brock's Ninetales 3/132, December 26: four of 14 photos were left at the 225 pixels of eBay's search results.
    assert.deepEqual(sellerPhotoUrls([photo("front", 1600), photo("unread", 225), photo("front", 225)]), [photo("front", 1600), photo("unread", 1600)]);
    const other = "https://i.ebayimg.com/images/g/x/s-l225.jpg?set_id=1";
    assert.deepEqual(sellerPhotoUrls([other]), [other], "an address with a query keeps its own size");
});
