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

test("multi-edition sets get each photo's edition; other sets are left alone", async () => {
    const checked: string[] = [];
    const reader = async (url: string) => { checked.push(url); return url.includes("pkmnprices") ? read("present", "absent") : read("absent", "present"); };
    const [labeled] = await withCatalogPhotoEditions([blastoise], undefined, reader);
    assert.equal(labeled!.imageEdition, "first-edition"); assert.equal(labeled!.fallbackImageEdition, "unlimited");
    const modern = { ...blastoise, set: "151" };
    assert.deepEqual(await withCatalogPhotoEditions([modern], undefined, reader), [modern]);
    const [shadowless] = await withCatalogPhotoEditions([{ ...blastoise, set: "Base Set (Shadowless)", edition: "shadowless" }], undefined, reader);
    assert.equal(shadowless!.fallbackImageEdition, "unlimited", "a Shadowless record's backup photo is checked too");
    assert.equal(checked.length, 4);
});

test("a failed check leaves the photo unlabeled instead of failing the search", async () => {
    const [card] = await withCatalogPhotoEditions([blastoise], undefined, async () => { throw new Error("offline"); });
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
