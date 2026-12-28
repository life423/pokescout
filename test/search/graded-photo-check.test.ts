import assert from "node:assert/strict";
import test from "node:test";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { checkListingPhoto, judgePhotoCheck, photoCheckImageUrl, type PhotoCheckReading } from "../../server/search/graded/photo-check.ts";
import { sellerSuggestsOtherPrinting, titleNamesOtherProduct } from "../../server/search/graded/title-rules.ts";
import { getBudgetContext } from "../../server/ai/usage-context.ts";
import type { SearchListing } from "../../shared/card-search.ts";

const target = parseCardSearch({ name: "Blastoise", number: "002/102", set: "Base Set", year: 1999, finish: "holo", edition: "unlimited", grader: "PSA", grade: "9" });
const reading = (changes: Partial<PhotoCheckReading> = {}): PhotoCheckReading => ({ holder: "slab", grader: "PSA", grade: "9", language: "english",
    anniversaryLogo: "absent", collectorNumber: "2/102", ...changes });

test("the lead-photo check rules out only plainly visible mismatches", () => {
    assert.equal(judgePhotoCheck(reading(), target).plausible, true);
    for (const [changes, pattern] of [
        [{ grade: "2" }, /grade 2/], [{ grade: "EX 5" }, /grade 5/], [{ grade: "5 EX" }, /grade 5/], [{ grader: "CGC" }, /CGC/], [{ language: "japanese" }, /English/],
        [{ anniversaryLogo: "present" }, /Celebrations/], [{ collectorNumber: "2/130" }, /2\/130/], [{ holder: "raw" }, /ungraded/],
    ] as const) {
        const result = judgePhotoCheck(reading(changes as Partial<PhotoCheckReading>), target);
        assert.equal(result.plausible, false, JSON.stringify(changes));
        assert.match(result.reason!, pattern);
    }
    // Anything unread, a qualifier or a missing photo leaves the copy for the full label read.
    for (const changes of [{ grade: "unreadable" }, { grade: "9 OC" }, { grader: "unreadable" }, { language: "unreadable" },
        { anniversaryLogo: "unreadable" }, { collectorNumber: "unreadable" }, { collectorNumber: "#2" }, { holder: "unreadable" }] as const)
        assert.equal(judgePhotoCheck(reading(changes as Partial<PhotoCheckReading>), target).plausible, true, JSON.stringify(changes));
    assert.equal(judgePhotoCheck(null, target).plausible, true);
    assert.equal(judgePhotoCheck(reading({ anniversaryLogo: "present" }), parseCardSearch({ ...target, set: "Celebrations: Classic Collection" })).plausible, true);
});

test("a grader or grade misread on the lead photo is unsure when the title claims the requested slab", () => {
    // A real PSA 9 Blastoise whose small label was read as "BGA".
    for (const title of ["1999 Pokemon Game #2 Blastoise Holo PSA 9", "Blastoise Base Set PSA MINT 9", "PSA 9 Blastoise 2/102"]) {
        assert.equal(judgePhotoCheck(reading({ grader: "BGA" }), target, title).plausible, true, title);
        assert.equal(judgePhotoCheck(reading({ grade: "8" }), target, title).plausible, true, title);
    }
    // Without that claim, or when the title names another slab, the photo still rules it out.
    for (const title of ["Blastoise Base Set CGC 9", "Blastoise BGS 9.5 Base Set", "Blastoise PSA 10", "Blastoise PSA 9.5", ""]) {
        assert.equal(judgePhotoCheck(reading({ grader: "CGC" }), target, title).plausible, title.includes("PSA 9") && !title.includes("9.5"), title);
    }
    // Everything else a quick look can see plainly still rules a copy out whatever the title says.
    assert.equal(judgePhotoCheck(reading({ language: "japanese" }), target, "Blastoise PSA 9").plausible, false);
    assert.equal(judgePhotoCheck(reading({ collectorNumber: "2/130" }), target, "Blastoise PSA 9").plausible, false);
});

test("a slab taken for a bare card at an angle goes to the full label read when its title claims the requested slab", () => {
    const title = "Blastoise 2/102 Base Set PSA 9";
    for (const change of [{ holder: "raw" }, { holder: "not-a-card" }, { collectorNumber: "7/102" }] as const) {
        assert.equal(judgePhotoCheck(reading(change), target, title).plausible, true, JSON.stringify(change));
        assert.equal(judgePhotoCheck(reading(change), target, "Blastoise Base Set").plausible, false, JSON.stringify(change));
    }
    // A German copy stays out whatever its title says.
    assert.equal(judgePhotoCheck(reading({ language: "other" }), target, title).plausible, false);
});

test("the photo check reads an 800 px eBay rendition and skips listings without a usable photo", async () => {
    assert.equal(photoCheckImageUrl("https://i.ebayimg.com/images/g/abc/s-l1600.jpg"), "https://i.ebayimg.com/images/g/abc/s-l800.jpg");
    assert.equal(photoCheckImageUrl("https://example.com/s-l1600.jpg"), null);
    const row = { id: "v1|123456789012|0", title: "Blastoise graded slab", image: null, images: [] } as unknown as SearchListing;
    const searchId = "b5b1a17e-0000-4000-8000-000000000000";
    assert.deepEqual(await checkListingPhoto(searchId, row, target, undefined, async () => { throw new Error("must not read"); }), { plausible: true });
    const seen: string[] = [];
    const withPhoto = { ...row, image: "https://i.ebayimg.com/images/g/abc/s-l500.jpg" };
    assert.equal((await checkListingPhoto(searchId, withPhoto, target, undefined, async url => {
        // The spending guard refuses paid AI without the search it belongs to.
        assert.deepEqual(getBudgetContext(), { searchId, listingId: row.id, find: true });
        seen.push(url); return reading({ grade: "2" });
    })).plausible, false);
    assert.deepEqual(seen, ["https://i.ebayimg.com/images/g/abc/s-l800.jpg"]);
});

test("titles that suggest another printing are flagged for the back of the line", () => {
    const row = (title: string) => ({ title }) as SearchListing;
    for (const title of ["2021 Pokemon Celebrations Blastoise PSA 9", "Japanese Base Set Blastoise PSA 9", "カメックス PSA 9", "Blastoise JPN PSA 9"])
        assert.equal(sellerSuggestsOtherPrinting(row(title), target), true, title);
    for (const title of ["1999 Pokemon Game Blastoise PSA 9", "Blastoise 2/102 Base Set PSA 9 not Japanese 1999", "PSA 9 Blastoise Holo"])
        assert.equal(sellerSuggestsOtherPrinting(row(title), target), title.includes("not Japanese"), title);
});

test("titles naming a different product are skipped before the photo check; grade and language text never are", () => {
    const row = (title: string) => ({ title }) as SearchListing;
    for (const [title, product] of [["1999 Topps Pokemon TV #9 Blastoise PSA 9", "Topps"], ["1999 Pokemon Blastoise Burger King Exclusive PSA 9", "Burger King"],
        ["1999 Pokemon Rummy Nintendo Base Set Blastoise Queen of Diamonds PSA 9", "Rummy"], ["1999 MERLIN POKEMON BLASTOISE #231 PSA 9", "Merlin"],
        ["1999 Pokemon Action Flipz #S-4 Blastoise PSA 9", "Flipz"], ["2000 POKEMON BASE SET 2 #2 BLASTOISE-HOLO PSA 9", "Base Set 2"],
        ["2000 Pokemon Blastoise 2/130 Holo PSA 9", "card 2/130"], ["2021 Pokemon Celebrations #2 Blastoise Classic Collection PSA 9", "Celebrations"],
        ["Blastoise Celebrations Classic Coll Base Set #2 PSA 9", "Celebrations"]] as const)
        assert.equal(titleNamesOtherProduct(row(title), target), product, title);
    for (const title of ["1999 Pokemon Base Set Blastoise Holo 2/102 PSA 9 MINT", "1999 Blastoise Base Set 2/102 PSA 9", "1999 POKEMON GAME #2 BLASTOISE-HOLO PSA 9",
        "Blastoise Base Set PSA 9 NOT Celebrations", "1999 Pokemon Blastoise Base Set #2 Holo PSA 9", "1996 Japanese Base Set Blastoise PSA 9", "Blastoise Base Set PSA 8", "Blastoise PSA 9/10 quality Base Set 1999"])
        assert.equal(titleNamesOtherProduct(row(title), target), null, title);
    // A requested reprint set is never "another product".
    assert.equal(titleNamesOtherProduct(row("2021 Celebrations Classic Collection Blastoise PSA 9"), { ...target, set: "Celebrations: Classic Collection" }), null);
    assert.equal(titleNamesOtherProduct(row("Blastoise Base Set 2 2/130 PSA 9"), { ...target, set: "Base Set 2", number: "2/130" }), null);
});
