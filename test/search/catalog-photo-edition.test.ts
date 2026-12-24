import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { backupCatalogPhoto } from "../../server/search/catalog/catalog.ts";
import { writeCache } from "../../server/lib/cache.ts";
import { imageKind, photoEdition, savedReading, stampCloseUps, withCatalogPhotoEditions, type PhotoReading } from "../../server/search/catalog/catalog-photo-edition.ts";
import { catalogPhotosForEdition, darkBlastoiseUnlimitedPhoto, fossilLaprasUnlimitedPhoto } from "../../shared/catalog-photo.ts";
import type { CatalogChoice } from "../../shared/search-plan.ts";
import type { WrongEdition } from "../../server/search/catalog/wrong-edition-log.ts";

// The one Base Set card without an inspected Unlimited scan.
const machamp: CatalogChoice = { catalogId: "pkmnprices-2", name: "Machamp", number: "8/102", set: "Base Set", year: 1999, finishes: ["holo"],
    image: "https://images.pkmnprices.com/cards/2.jpg", fallbackImage: "https://assets.tcgdex.net/en/base/base1/2/high.webp" };
const read = (stamp: PhotoReading["firstEditionStamp"], shadow: PhotoReading["artworkShadow"], year99: PhotoReading["copyrightNintendo99"] = "unreadable"): PhotoReading =>
    ({ firstEditionStamp: stamp, artworkShadow: shadow, copyrightNintendo99: year99 });

test("the stamp and the artwork shadow name the edition; only Base Set has Shadowless", () => {
    assert.equal(photoEdition(read("present", "absent"), "Base Set"), "first-edition");
    assert.equal(photoEdition(read("absent", "present"), "Base Set"), "unlimited");
    assert.equal(photoEdition(read("absent", "absent"), "Base Set (Shadowless)"), "shadowless");
    assert.equal(photoEdition(read("absent", "unreadable"), "Base Set"), null);
    assert.equal(photoEdition(read("absent", "unreadable", "present"), "Base Set"), null, "a reported 99 is often a misreading, so it can't name Shadowless alone");
    assert.equal(photoEdition(read("absent", "unreadable", "absent"), "Base Set"), "unlimited", "Nintendo years ending at 98 mark Unlimited");
    assert.equal(photoEdition(read("absent", "present", "present"), "Base Set"), "unlimited", "on a clean catalog scan the shadow outranks the tiny year line");
    assert.equal(photoEdition(read("absent", "absent"), "Jungle"), "unlimited");
    assert.equal(photoEdition(read("unreadable", "present"), "Jungle"), null);
    assert.equal(photoEdition(null, "Jungle"), null);
});

test("only check stock images when the requested edition needs verification", async () => {
    const checked: string[] = [];
    const reader = async (url: string) => { checked.push(url); return read("absent", "present"); };
    await withCatalogPhotoEditions([{ ...machamp, set: "151" }], undefined, reader, "unlimited");
    assert.deepEqual(checked, []);
    const [card] = await withCatalogPhotoEditions([machamp], undefined, reader, "unlimited");
    assert.deepEqual(checked, [machamp.image]);
    assert.equal(card!.imageEdition, "unlimited");
    assert.equal(card!.fallbackImageEdition, undefined);
});

test("a wrong or unreadable stock image checks its backup only after the primary", async () => {
    for (const first of [read("present", "absent"), null]) {
        const calls: string[] = [];
        const primary = { ...machamp, provider: "PKMNPrices" as const, fallbackImage: undefined };
        const [card] = await withCatalogPhotoEditions([primary], undefined, async url => {
            calls.push(url);
            return url === machamp.image ? first : read("absent", "present");
        }, "unlimited", async () => { calls.push("catalog fallback"); return machamp.fallbackImage; });
        assert.deepEqual(calls, [machamp.image, "catalog fallback", machamp.fallbackImage]);
        assert.deepEqual(catalogPhotosForEdition(card!, "unlimited"), [machamp.fallbackImage]);
    }
});

test("a failed check leaves the photo unlabeled instead of failing the search", async () => {
    const [card] = await withCatalogPhotoEditions([machamp], undefined, async () => { throw new Error("offline"); }, "unlimited");
    assert.equal(card!.imageEdition, undefined);
});

test("a specific edition shows only photos confirmed to be that edition", () => {
    const labeled = { ...machamp, imageEdition: "first-edition" as const, fallbackImageEdition: "unlimited" as const };
    assert.deepEqual(catalogPhotosForEdition(labeled, "unlimited"), [machamp.fallbackImage]);
    assert.deepEqual(catalogPhotosForEdition(labeled, "first-edition"), [machamp.image]);
    assert.deepEqual(catalogPhotosForEdition(labeled, "shadowless"), [], "no confirmed Shadowless photo shows the card tile");
    assert.deepEqual(catalogPhotosForEdition(labeled, "any"), [machamp.fallbackImage, machamp.image], "any edition is pictured as Unlimited first");
    assert.deepEqual(catalogPhotosForEdition(machamp, "any"), [machamp.image, machamp.fallbackImage]);
    assert.deepEqual(catalogPhotosForEdition(machamp, "unlimited"), [], "an unchecked photo is never shown for a specific edition");
    assert.deepEqual(catalogPhotosForEdition({ ...machamp, set: "151" }, "unlimited"), [machamp.image, machamp.fallbackImage], "single-edition sets are unaffected");
});

test("image type comes from the file's bytes, not the host's label", () => {
    assert.equal(imageKind(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])), "jpeg");
    assert.equal(imageKind(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d])), "png");
    assert.equal(imageKind(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 ")), "webp");
    assert.equal(imageKind(new TextEncoder().encode("<html>")), null);
});

test("Fossil holo Lapras Unlimited uses its inspected scan even with an old incorrect catalog label", () => {
    const card = { ...machamp, name: "Lapras", set: "Fossil", number: "10/62", imageEdition: "unlimited" as const };
    assert.deepEqual(catalogPhotosForEdition(card, "unlimited"), [fossilLaprasUnlimitedPhoto]);
    assert.deepEqual(catalogPhotosForEdition(card, "first-edition"), ["https://assets.tcgdex.net/en/base/base3/10/high.webp"]);
    assert.deepEqual(catalogPhotosForEdition({ ...card, number: "25/62" }, "unlimited"), [card.image]);
});

test("Dark Blastoise shows the selected edition for both catalog spellings of holo 3/82", () => {
    for (const number of ["3/82", "03/82"]) {
        const card = { ...machamp, name: "Dark Blastoise", set: "Team Rocket", number };
        assert.deepEqual(catalogPhotosForEdition(card, "any"), [darkBlastoiseUnlimitedPhoto]);
        assert.deepEqual(catalogPhotosForEdition(card, "unlimited"), [darkBlastoiseUnlimitedPhoto]);
        assert.deepEqual(catalogPhotosForEdition(card, "first-edition"), ["https://assets.tcgdex.net/en/base/base5/3/high.webp"]);
        assert.match(catalogPhotosForEdition({ ...card, number: "20/82" }, "unlimited")[0]!, /34329f8c/, "the non-holo has its own scan");
    }
});

test("the Base Set Mewtwo scan is kept separate from Shadowless, first edition and Classic", () => {
    const base = { name: "Mewtwo", number: "010/102", set: "Base Set" };
    assert.match(catalogPhotosForEdition(base, "unlimited")[0]!, /images\.pricecharting\.com/);
    assert.deepEqual(catalogPhotosForEdition(base, "shadowless"), ["https://images.scrydex.com/pokemon/base1-10s/large"]);
    assert.deepEqual(catalogPhotosForEdition(base, "first-edition"), ["https://assets.tcgdex.net/en/base/base1/10/high.webp"]);
    assert.deepEqual(catalogPhotosForEdition({ ...base, set: "Trading Card Game Classic", number: "014/034" }, "unlimited"), []);
});

test("a reviewed Unlimited scan needs no AI call for catalog artwork", async () => {
    const card = { ...machamp, name: "Mewtwo", number: "10/102" };
    let calls = 0;
    const result = await withCatalogPhotoEditions([card], undefined, async () => { calls++; return null; }, "unlimited");
    assert.deepEqual(result, [card]);
    assert.equal(calls, 0);
});

test("the stamp close-ups hold both places a stamp is printed, enlarged", async () => {
    const mark = (left: number, top: number, input: string) => ({ left, top, input: { create: { width: 18, height: 18, channels: 3 as const, background: input } } });
    // 322 x 450, as catalogs serve them: under the artwork on a Pokemon card, low on the left on a Trainer card.
    const card = await sharp({ create: { width: 322, height: 450, channels: 3, background: "#fff" } })
        .composite([mark(28, 250, "#f00"), mark(24, 395, "#00f")]).png().toBuffer();
    const [pokemon, trainer] = await stampCloseUps(card);
    for (const [image, channel] of [[pokemon!, 0], [trainer!, 2]] as const) {
        const { data, info } = await sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true });
        assert.equal(info.width, 1000);
        let marked = 0;
        for (let i = 0; i < data.length; i += info.channels) if (data[i + channel]! > 200 && data[i + 2 - channel]! < 60) marked++;
        assert.ok(marked > 60 * 60, "the mark is there and at least 60 pixels wide");
    }
});

test("an old saved answer counts only when it saw the stamp", async () => {
    const url = "https://images.pkmnprices.com/cards/", old = (name: string, stamp: PhotoReading["firstEditionStamp"]) =>
        writeCache(`catalog:photo-edition:v4:${url}${name}`, { reading: read(stamp, "present") });
    await old("saw", "present"); await old("missed", "absent"); await old("again", "absent");
    await writeCache(`catalog:photo-edition:v6:${url}again`, { reading: read("absent", "present") });
    assert.equal((await savedReading(url + "saw"))?.firstEditionStamp, "present");
    assert.equal(await savedReading(url + "missed"), null);
    assert.equal((await savedReading(url + "again"))?.firstEditionStamp, "absent");
});

test("a TCGdex card whose only picture is another edition borrows PKMNPrices' picture of the same card", async () => {
    const wigglytuff: CatalogChoice = { catalogId: "tcgdex-base2-16", name: "Wigglytuff", number: "16/64", set: "Jungle", year: 1999, finishes: ["holo"],
        image: "https://assets.tcgdex.net/en/base/base2/16/high.webp" };
    const image = "https://images.pkmnprices.com/cards/wigglytuff.webp", asked: unknown[] = [];
    const preferred = async (query: unknown) => { asked.push(query); return { status: "matched" as const, truncated: false, candidates: [
        { ...wigglytuff, provider: "PKMNPrices" as const, catalogId: "pkmnprices-9", number: "28/64", image: image + "?non-holo" },
        { ...wigglytuff, provider: "PKMNPrices" as const, catalogId: "pkmnprices-8", image }] }; };
    const [card] = await withCatalogPhotoEditions([wigglytuff], undefined, async url => read(url === image ? "absent" : "present", "present"), "unlimited",
        (choice, signal) => backupCatalogPhoto(choice, signal, { preferred }), async () => {});
    assert.deepEqual(asked, [{ name: "Wigglytuff", set: "Jungle", number: "16/64" }]);
    assert.deepEqual(catalogPhotosForEdition(card!, "unlimited"), [image]);
    assert.equal(await backupCatalogPhoto(wigglytuff, undefined, { preferred: async () => { throw new Error("no credits left"); } }), undefined);
});

test("Base Set holos show their inspected Unlimited scan without a lookup, and Shadowless never borrows it", async () => {
    const tcgdex = { ...machamp, name: "Blastoise", number: "2/102", finishes: ["holo" as const], catalogId: "tcgdex-base1-2", image: machamp.fallbackImage, fallbackImage: undefined };
    const never = async () => { throw new Error("no check needed"); };
    const [card] = await withCatalogPhotoEditions([tcgdex], undefined, never, "unlimited", never);
    const [unlimited] = catalogPhotosForEdition(card!, "unlimited");
    assert.match(unlimited!, /images\.pricecharting\.com\/fduultrrfpaofkxz\/1600\.jpg$/);
    assert.deepEqual(catalogPhotosForEdition(card!, "first-edition"), [tcgdex.image]);
    assert.match(catalogPhotosForEdition(card!, "shadowless")[0]!, /0f6ceabe/);
    assert.deepEqual(catalogPhotosForEdition({ ...tcgdex, name: "Machamp", number: "8/102" }, "shadowless"), []);
    assert.deepEqual(catalogPhotosForEdition({ ...tcgdex, name: "Machamp", number: "8/102" }, "unlimited"), []);
});

test("any edition is pictured as Unlimited: a stamped photo is logged and gives way to an Unlimited one", async () => {
    const logged: WrongEdition[] = [], card = { ...machamp, set: "Jungle", number: "9/64" };
    const [checked] = await withCatalogPhotoEditions([card], undefined, async url => read(url === card.image ? "present" : "absent", "present"), "any",
        async () => undefined, async entry => { logged.push(entry); });
    assert.deepEqual(logged.map(({ url, wanted, shows, where }) => [url, wanted, shows, where]), [[card.image, "unlimited", "first-edition", "find"]]);
    assert.equal(catalogPhotosForEdition(checked!, "any")[0], card.fallbackImage);
    const pichu = { ...card, name: "Pichu", set: "Neo Genesis", number: "012/111" };
    const [known] = await withCatalogPhotoEditions([pichu], undefined, async () => { throw new Error("not needed"); }, "any");
    assert.match(catalogPhotosForEdition(known!, "any")[0]!, /2591045f/);
});

test("a search for any edition never waits long for its picture's edition", async () => {
    const start = Date.now(), card = { ...machamp, set: "Jungle", number: "9/64" };
    assert.deepEqual(await withCatalogPhotoEditions([card], undefined, () => new Promise(() => {}), "any"), [card]);
    assert.ok(Date.now() - start < 3000);
});
