import assert from "node:assert/strict";
import test from "node:test";
import { withCatalogPhotoEditions } from "../../server/search/catalog-photo-edition.ts";
import { catalogPhotosForEdition } from "../../shared/catalog-photo.ts";
import type { CatalogChoice } from "../../shared/search-plan.ts";

const alakazam: CatalogChoice = { catalogId: "pkmnprices-1", name: "Alakazam", number: "1/102", set: "Base Set", year: 1999, finishes: ["holo"],
    image: "https://images.pkmnprices.com/cards/1.jpg", fallbackImage: "https://assets.tcgdex.net/en/base/base1/1/high.webp" };

test("two-edition sets get each catalog photo's edition; other sets are left alone", async () => {
    const checked: string[] = [];
    const stamps = async (url: string) => { checked.push(url); return url.includes("pkmnprices") ? "first-edition" as const : "none" as const; };
    const [labeled] = await withCatalogPhotoEditions([alakazam], undefined, stamps);
    assert.equal(labeled!.imageStamp, "first-edition"); assert.equal(labeled!.fallbackImageStamp, "none");
    const modern = { ...alakazam, set: "151" };
    assert.deepEqual(await withCatalogPhotoEditions([modern], undefined, stamps), [modern]);
    const shadowless = { ...alakazam, edition: "shadowless" as const };
    assert.deepEqual(await withCatalogPhotoEditions([shadowless], undefined, stamps), [shadowless], "a catalog record that names its edition needs no check");
    assert.equal(checked.length, 2);
});

test("a failed check leaves the photo unlabeled instead of failing the search", async () => {
    const [card] = await withCatalogPhotoEditions([alakazam], undefined, async () => { throw new Error("offline"); });
    assert.equal(card!.imageStamp, undefined);
});

test("only photos of the selected edition are shown", () => {
    const labeled = { ...alakazam, imageStamp: "first-edition" as const, fallbackImageStamp: "none" as const };
    assert.deepEqual(catalogPhotosForEdition(labeled, "unlimited"), [alakazam.fallbackImage]);
    assert.deepEqual(catalogPhotosForEdition(labeled, "first-edition"), [alakazam.image]);
    assert.deepEqual(catalogPhotosForEdition(labeled, "any"), [alakazam.image, alakazam.fallbackImage]);
    assert.deepEqual(catalogPhotosForEdition({ ...labeled, fallbackImageStamp: "first-edition" }, "unlimited"), [], "no matching photo shows the card tile");
    assert.deepEqual(catalogPhotosForEdition(alakazam, "unlimited"), [alakazam.image, alakazam.fallbackImage], "unchecked photos still show");
});
