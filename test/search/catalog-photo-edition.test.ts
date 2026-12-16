import assert from "node:assert/strict";
import test from "node:test";
import { imageKind, photoEdition, withCatalogPhotoEditions, type PhotoReading } from "../../server/search/catalog-photo-edition.ts";
import { catalogPhotosForEdition, darkBlastoiseUnlimitedPhoto, fossilLaprasUnlimitedPhoto } from "../../shared/catalog-photo.ts";
import type { CatalogChoice } from "../../shared/search-plan.ts";

const blastoise: CatalogChoice = { catalogId: "pkmnprices-2", name: "Blastoise", number: "2/102", set: "Base Set", year: 1999, finishes: ["holo"],
    image: "https://images.pkmnprices.com/cards/2.jpg", fallbackImage: "https://assets.tcgdex.net/en/base/base1/2/high.webp" };
const read = (stamp: PhotoReading["firstEditionStamp"], shadow: PhotoReading["artworkShadow"], year99: PhotoReading["copyrightNintendo99"] = "unreadable"): PhotoReading =>
    ({ firstEditionStamp: stamp, artworkShadow: shadow, copyrightNintendo99: year99 });

test("the stamp and the artwork shadow name the edition; only Base Set has Shadowless", () => {
    assert.equal(photoEdition(read("present", "absent"), "Base Set"), "first-edition");
    assert.equal(photoEdition(read("absent", "present"), "Base Set"), "unlimited");
    assert.equal(photoEdition(read("absent", "absent"), "Base Set (Shadowless)"), "shadowless");
    assert.equal(photoEdition(read("absent", "unreadable"), "Base Set"), null);
    assert.equal(photoEdition(read("absent", "unreadable", "present"), "Base Set"), "shadowless", "the 99 in the Nintendo years marks Shadowless");
    assert.equal(photoEdition(read("absent", "unreadable", "absent"), "Base Set"), "unlimited", "Nintendo years ending at 98 mark Unlimited");
    assert.equal(photoEdition(read("absent", "present", "present"), "Base Set"), "unlimited", "on a clean catalog scan the shadow outranks the tiny year line");
    assert.equal(photoEdition(read("absent", "absent"), "Jungle"), "unlimited");
    assert.equal(photoEdition(read("unreadable", "present"), "Jungle"), null);
    assert.equal(photoEdition(null, "Jungle"), null);
});

test("only check stock images when the requested edition needs verification", async () => {
    const checked: string[] = [];
    const reader = async (url: string) => { checked.push(url); return read("absent", "present"); };
    await withCatalogPhotoEditions([blastoise], undefined, reader, "any");
    await withCatalogPhotoEditions([{ ...blastoise, set: "151" }], undefined, reader, "unlimited");
    assert.deepEqual(checked, []);
    const [card] = await withCatalogPhotoEditions([blastoise], undefined, reader, "unlimited");
    assert.deepEqual(checked, [blastoise.image]);
    assert.equal(card!.imageEdition, "unlimited");
    assert.equal(card!.fallbackImageEdition, undefined);
});

test("a wrong or unreadable stock image checks its backup only after the primary", async () => {
    for (const first of [read("present", "absent"), null]) {
        const calls: string[] = [];
        const primary = { ...blastoise, provider: "PKMNPrices" as const, fallbackImage: undefined };
        const [card] = await withCatalogPhotoEditions([primary], undefined, async url => {
            calls.push(url);
            return url === blastoise.image ? first : read("absent", "present");
        }, "unlimited", async () => { calls.push("catalog fallback"); return blastoise.fallbackImage; });
        assert.deepEqual(calls, [blastoise.image, "catalog fallback", blastoise.fallbackImage]);
        assert.deepEqual(catalogPhotosForEdition(card!, "unlimited"), [blastoise.fallbackImage]);
    }
});

test("a failed check leaves the photo unlabeled instead of failing the search", async () => {
    const [card] = await withCatalogPhotoEditions([blastoise], undefined, async () => { throw new Error("offline"); }, "unlimited");
    assert.equal(card!.imageEdition, undefined);
});

test("a specific edition shows only photos confirmed to be that edition", () => {
    const labeled = { ...blastoise, imageEdition: "first-edition" as const, fallbackImageEdition: "unlimited" as const };
    assert.deepEqual(catalogPhotosForEdition(labeled, "unlimited"), [blastoise.fallbackImage]);
    assert.deepEqual(catalogPhotosForEdition(labeled, "first-edition"), [blastoise.image]);
    assert.deepEqual(catalogPhotosForEdition(labeled, "shadowless"), [], "no confirmed Shadowless photo shows the card tile");
    assert.deepEqual(catalogPhotosForEdition(labeled, "any"), [blastoise.image, blastoise.fallbackImage]);
    assert.deepEqual(catalogPhotosForEdition(blastoise, "unlimited"), [], "an unchecked photo is never shown for a specific edition");
    assert.deepEqual(catalogPhotosForEdition({ ...blastoise, set: "151" }, "unlimited"), [blastoise.image, blastoise.fallbackImage], "single-edition sets are unaffected");
});

test("image type comes from the file's bytes, not the host's label", () => {
    assert.equal(imageKind(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "jpeg");
    assert.equal(imageKind(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d])), "png");
    assert.equal(imageKind(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ")), "webp");
    assert.equal(imageKind(new TextEncoder().encode("<html>")), null);
});

test("Fossil holo Lapras Unlimited uses its inspected scan even with an old incorrect catalog label", () => {
    const card = { ...blastoise, name: "Lapras", set: "Fossil", number: "10/62", imageEdition: "unlimited" as const };
    assert.deepEqual(catalogPhotosForEdition(card, "unlimited"), [fossilLaprasUnlimitedPhoto]);
    assert.deepEqual(catalogPhotosForEdition(card, "first-edition"), ["https://assets.tcgdex.net/en/base/base3/10/high.webp"]);
    assert.deepEqual(catalogPhotosForEdition({ ...card, number: "25/62" }, "unlimited"), [card.image]);
});

test("Dark Blastoise shows the selected edition for both catalog spellings of holo 3/82", () => {
    for (const number of ["3/82", "03/82"]) {
        const card = { ...blastoise, name: "Dark Blastoise", set: "Team Rocket", number };
        assert.deepEqual(catalogPhotosForEdition(card, "any"), [darkBlastoiseUnlimitedPhoto]);
        assert.deepEqual(catalogPhotosForEdition(card, "unlimited"), [darkBlastoiseUnlimitedPhoto]);
        assert.deepEqual(catalogPhotosForEdition(card, "first-edition"), ["https://assets.tcgdex.net/en/base/base5/3/high.webp"]);
        assert.deepEqual(catalogPhotosForEdition({ ...card, number: "20/82" }, "unlimited"), []);
    }
});

test("the Base Set Mewtwo scan is kept separate from Shadowless, first edition and Classic", () => {
    const base = { name: "Mewtwo", number: "010/102", set: "Base Set" };
    assert.match(catalogPhotosForEdition(base, "unlimited")[0]!, /images\.pricecharting\.com/);
    assert.deepEqual(catalogPhotosForEdition(base, "shadowless"), []);
    assert.deepEqual(catalogPhotosForEdition(base, "first-edition"), []);
    assert.deepEqual(catalogPhotosForEdition({ ...base, set: "Trading Card Game Classic", number: "014/034" }, "unlimited"), []);
});

test("a reviewed Unlimited scan needs no AI call for catalog artwork", async () => {
    const card = { ...blastoise, name: "Mewtwo", number: "10/102" };
    let calls = 0;
    const result = await withCatalogPhotoEditions([card], undefined, async () => { calls++; return null; }, "unlimited");
    assert.deepEqual(result, [card]);
    assert.equal(calls, 0);
});
