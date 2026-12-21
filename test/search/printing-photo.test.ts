import assert from "node:assert/strict";
import test from "node:test";
import { printingPhoto, fossilLaprasUnlimitedPhoto } from "../../shared/catalog-photo.ts";
import { photoForPrinting } from "../../server/search/catalog-photo-edition.ts";
import { cardPrices, printingsFromChoices, valueCard } from "../../server/value/service.ts";
import { createSalesStore } from "../../server/value/sales-store.ts";
import { resolveMoverImages, type ImageCache, type ImageCacheDocument } from "../../server/movers/images.ts";
import { emptyLists, type MoverRow, type MoversSnapshot } from "../../shared/movers/types.ts";

// Synthetic cards only. A catalog keeps one stock photo per card record, but one record can cover
// 1st Edition and Unlimited (and Shadowless) printings, so the photo is bound to the printing it shows.

const stock = "https://images.pkmnprices.com/cards/00000000000000aa.webp";
const jungle = { name: "Testmon", number: "5/64", set: "Jungle", image: stock };

test("a WOTC two-edition card shows its stock photo only for the edition the photo shows", () => {
    assert.equal(printingPhoto({ ...jungle, imageEdition: "first-edition" }, "unlimited"), null, "a 1st Edition scan never stands in for Unlimited");
    assert.equal(printingPhoto({ ...jungle, imageEdition: "unlimited" }, "first-edition"), null, "and never the other way round");
    assert.equal(printingPhoto({ ...jungle, imageEdition: "first-edition" }, "first-edition"), stock);
    assert.equal(printingPhoto({ ...jungle, imageEdition: "unlimited" }, "unlimited"), stock);
    assert.equal(printingPhoto(jungle, "unlimited"), null, "an unchecked photo is not shown for a specific edition");
    assert.equal(printingPhoto({ ...jungle, imageEdition: "unlimited" }, null), stock, "a record with no edition word in a two-edition set is the Unlimited print");
    assert.equal(printingPhoto({ ...jungle, set: "Base Set (Shadowless)", imageEdition: "unlimited" }, "shadowless"), null, "Unlimited is not Shadowless");
});

test("cards printed in one edition keep their stock photo, and reviewed scans win", () => {
    assert.equal(printingPhoto({ ...jungle, set: "Scarlet & Violet 151" }, null), stock);
    assert.equal(printingPhoto({ ...jungle, set: "Scarlet & Violet 151", image: null }, null), null);
    assert.equal(printingPhoto({ name: "Lapras", number: "10/62", set: "Fossil", image: stock, imageEdition: "first-edition" }, "unlimited"), fossilLaprasUnlimitedPhoto);
});

test("the photo for a printing is checked once, only for two-edition sets, and a failed check shows no photo", async () => {
    const asked: string[] = [];
    const label = async (url: string) => { asked.push(url); return "first-edition" as const; };
    assert.equal(await photoForPrinting({ ...jungle, set: "Paldea Evolved" }, null, undefined, label), stock);
    assert.deepEqual(asked, [], "no check for a set printed once");
    assert.equal(await photoForPrinting(jungle, "unlimited", undefined, label), null);
    assert.equal(await photoForPrinting(jungle, "first-edition", undefined, label), stock);
    assert.equal(await photoForPrinting(jungle, null, undefined, async () => { throw new Error("offline"); }), null);
});

// A PKMNPrices record that prices both editions of one Jungle card under one stock photo.
const record = { id: 77, name: "Testmon", number: "5", total_set_number: 64, set: { name: "Jungle" }, image_url: stock, prices: [
    { source: "tcgplayer", currency: "USD", variant: "1st Edition Holofoil", condition: "Near Mint", market_price: 90 },
    { source: "tcgplayer", currency: "USD", variant: "Unlimited Holofoil", condition: "Near Mint", market_price: 30 }] };

test("Check value printing choices: the Unlimited choice never shows a 1st Edition stock photo", async () => {
    const asked: string[] = [];
    const options = await printingsFromChoices([{ catalogId: "pkmnprices-77", provider: "PKMNPrices", name: "Testmon", set: "Jungle", number: "5/64", year: null, finishes: ["holo"], image: stock }],
        async () => record, async url => { asked.push(url); return "first-edition"; });
    assert.deepEqual(options.map(option => [option.firstEdition, option.image]), [[false, null], [true, stock]]);
    assert.deepEqual(asked, [stock], "one check for the record's photo, shared by its printings");
});

test("Check value result: the printing's picture matches the edition asked for", async () => {
    const get = async (path: string) => path.startsWith("/cards/77") ? record : { data: [], pagination: { has_more: false } };
    const saved = new Map<string, unknown>();
    const sales = createSalesStore({ get, store: { read: async (key: string) => saved.get(key) ?? null, write: async (key: string, value: unknown) => { saved.set(key, value); } } });
    const value = async (firstEdition: boolean) => (await valueCard({ catalogId: "pkmnprices-77", finish: "holo", firstEdition, target: { kind: "graded", grader: "PSA", grade: "9", qualifier: null }, today: "2026-12-18" },
        undefined, { get, sales, read: async () => ({ reads: new Map(), failed: false }), label: async () => "first-edition" })).printing.image;
    assert.equal(await value(false), null);
    assert.equal(await value(true), stock);
    const prices = async (firstEdition: boolean) => (await cardPrices({ catalogId: "pkmnprices-77", finish: "holo", firstEdition }, undefined, get, async () => "first-edition")).printing.image;
    assert.equal(await prices(false), null, "the quick prices read binds its picture the same way");
    assert.equal(await prices(true), stock);
});

const row = (printing: string, set = "Jungle", id = "500"): MoverRow => ({ tcgplayerId: id, name: "Testmon", set, number: "5/64", printing, price: 40, previousPrice: 30,
    changePct: 33, changeUsd: 10, sales7d: 3, sales30d: 9 });
const snapshot = (rows: MoverRow[]): MoversSnapshot => ({ version: 1, generatedAt: "2026-12-20T13:00:00.000Z", source: "justtcg", lists: { ...emptyLists(), "7d-up": rows }, requestsUsed: 1 });
function memoryCache(document: ImageCacheDocument = { version: 1, entries: {} }) {
    const cache: ImageCache = { async load() { return structuredClone(document); }, async save(next) { document = structuredClone(next); } };
    return { cache, current: () => document };
}

test("Movers: one TCGplayer product's two editions share a photo only where the photo shows that edition", async () => {
    const memory = memoryCache();
    const labels: string[] = [];
    const label = async (url: string) => { labels.push(url); return "first-edition" as const; };
    const rows = [row("1st Edition Holofoil"), row("Unlimited Holofoil"), row("Holofoil", "Paldea Evolved", "600")];
    const first = await resolveMoverImages(snapshot(rows), { cache: memory.cache, lookup: async () => stock, label, now: () => new Date("2026-12-21T00:00:00Z") });
    assert.deepEqual(first.snapshot.lists["7d-up"].map(item => item.imageUrl), [stock, undefined, stock]);
    assert.deepEqual(labels, [stock], "one check for the WOTC product, none for a modern card");
    const again = await resolveMoverImages(snapshot(rows), { cache: memory.cache, lookup: async () => { throw new Error("no lookups"); }, label: async () => { throw new Error("no checks"); }, now: () => new Date("2026-12-22T00:00:00Z") });
    assert.deepEqual(again.snapshot.lists["7d-up"].map(item => item.imageUrl), [stock, undefined, stock], "the label is kept with the cached picture");
});

test("Movers: a failed photo check shows the placeholder and is tried again next run", async () => {
    const memory = memoryCache();
    const rows = [row("Unlimited Holofoil")];
    const first = await resolveMoverImages(snapshot(rows), { cache: memory.cache, lookup: async () => stock, label: async () => { throw new Error("offline"); } });
    assert.equal(first.snapshot.lists["7d-up"][0]!.imageUrl, undefined);
    const second = await resolveMoverImages(snapshot(rows), { cache: memory.cache, lookup: async () => stock, label: async () => "unlimited" });
    assert.equal(second.snapshot.lists["7d-up"][0]!.imageUrl, stock);
});
