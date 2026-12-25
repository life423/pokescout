import assert from "node:assert/strict";
import test from "node:test";
import { catalogPhotosForEdition, isVerifiedCatalogPhoto, printingPhoto, fossilLaprasUnlimitedPhoto } from "../../shared/catalog-photo.ts";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { photoForPrinting, readPhoto, withCatalogPhotoEditions } from "../../server/search/catalog/catalog-photo-edition.ts";
import { addWrongEdition, createWrongEditionLog, MAX_ROWS, type WrongEdition } from "../../server/search/catalog/wrong-edition-log.ts";
import express from "express";
import { cardPrices, printingOptions, printingsFromChoices, startPrintings, valueCard, waitingPhotos, withPhotos, type PrintingOption } from "../../server/value/service.ts";
import { valueRoutes } from "../../server/value/routes.ts";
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

test("the photo for a printing is checked only for two-edition sets, and every wrong edition is logged", async () => {
    const asked: string[] = [], logged: WrongEdition[] = [];
    const label = async (url: string) => { asked.push(url); return "first-edition" as const; };
    const log = async (entry: WrongEdition) => { logged.push(entry); };
    assert.equal(await photoForPrinting({ ...jungle, set: "Paldea Evolved" }, null, { label, log }), stock);
    assert.deepEqual(asked, [], "no check for a set printed once");
    assert.equal(await photoForPrinting({ ...jungle, catalogId: "pkmnprices-77" }, "unlimited", { label, log }), null);
    assert.equal(await photoForPrinting(jungle, "unlimited", { label, log }), null);
    assert.equal(await photoForPrinting(jungle, "first-edition", { label, log }), stock);
    assert.equal(await photoForPrinting(jungle, "unlimited", { label: async () => null, log }), null);
    assert.equal(await photoForPrinting(jungle, null, { label: async () => { throw new Error("offline"); }, log }), null);
    assert.deepEqual(logged.map(entry => [entry.wanted, entry.shows, entry.where, entry.catalogId]),
        [["unlimited", "first-edition", "check-value", "pkmnprices-77"], ["unlimited", "first-edition", "check-value", undefined], ["unlimited", "unknown", "check-value", undefined]],
        "logged every time it is wrong or unreadable; a right photo or a failed check is not");
});

test("Find logs a stock photo that shows another edition than the one searched", async () => {
    const logged: WrongEdition[] = [];
    await withCatalogPhotoEditions([{ catalogId: "pkmnprices-77", name: "Testmon", set: "Jungle", number: "5/64", year: null, finishes: ["holo"], image: stock }], undefined,
        async () => ({ firstEditionStamp: "present", artworkShadow: "present", copyrightNintendo99: "unreadable" }), "unlimited", async () => undefined, async entry => { logged.push(entry); });
    assert.deepEqual(logged.map(entry => [entry.url, entry.wanted, entry.shows, entry.where]), [[stock, "unlimited", "first-edition", "find"]]);
});

test("the wrong-edition log keeps one row per photo and edition, counts each time, and saves", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "wrong-edition-"));
    const log = createWrongEditionLog(path.join(dir, "wrong-edition.json"), () => new Date("2026-12-21T12:00:00Z"));
    const entry: WrongEdition = { url: stock, name: "Testmon", set: "Jungle", number: "5/64", wanted: "unlimited", shows: "first-edition", where: "check-value" };
    await log.record(entry); await log.record(entry); await log.record({ ...entry, wanted: "shadowless" });
    const saved = await log.load();
    assert.deepEqual(Object.values(saved.rows).map(row => [row.wanted, row.count]), [["unlimited", 2], ["shadowless", 1]]);
    let capped = { version: 1 as const, rows: {} };
    for (let n = 0; n <= MAX_ROWS; n++) capped = addWrongEdition(capped, { ...entry, url: stock + n }, new Date(Date.UTC(2026, 0, 1, 0, 0, n)));
    assert.equal(Object.keys(capped.rows).length, MAX_ROWS);
    assert.ok(!Object.keys(capped.rows).some(key => key.startsWith(stock + "0|")), "the least recently seen row goes first");
});

// A PKMNPrices record that prices both editions of one Jungle card under one stock photo.
const record = { id: 77, name: "Testmon", number: "5", total_set_number: 64, set: { name: "Jungle" }, image_url: stock, prices: [
    { source: "tcgplayer", currency: "USD", variant: "1st Edition Holofoil", condition: "Near Mint", market_price: 90 },
    { source: "tcgplayer", currency: "USD", variant: "Unlimited Holofoil", condition: "Near Mint", market_price: 30 }] };

test("Check value printing choices: the Unlimited choice never shows a 1st Edition stock photo", async () => {
    const asked: string[] = [], logged: WrongEdition[] = [];
    const options = await printingsFromChoices([{ catalogId: "pkmnprices-77", provider: "PKMNPrices", name: "Testmon", set: "Jungle", number: "5/64", year: null, finishes: ["holo"], image: stock }],
        async () => record, async url => { asked.push(url); return "first-edition"; }, async entry => { logged.push(entry); });
    assert.deepEqual(options.map(option => [option.firstEdition, option.image]), [[false, null], [true, stock]]);
    assert.deepEqual(asked, [stock], "one check for the record's photo, shared by its printings");
    assert.deepEqual(logged.map(entry => [entry.wanted, entry.catalogId]), [["unlimited", "pkmnprices-77"]], "logged once for the printing it doesn't show");
});

test("Check value result: the printing's picture matches the edition asked for", async () => {
    const get = async (path: string) => path.startsWith("/cards/77") ? record : { data: [], pagination: { has_more: false } };
    const saved = new Map<string, unknown>();
    const sales = createSalesStore({ get, store: { read: async (key: string) => saved.get(key) ?? null, write: async (key: string, value: unknown) => { saved.set(key, value); } } });
    const value = async (firstEdition: boolean) => (await valueCard({ catalogId: "pkmnprices-77", finish: "holo", firstEdition, target: { kind: "graded", grader: "PSA", grade: "9", qualifier: null }, today: "2026-12-18" },
        undefined, { get, sales, read: async () => ({ reads: new Map(), failed: false }), label: async () => "first-edition", log: async () => {} })).printing.image;
    assert.equal(await value(false), null);
    assert.equal(await value(true), stock);
    const prices = async (firstEdition: boolean) => (await cardPrices({ catalogId: "pkmnprices-77", finish: "holo", firstEdition }, undefined, get, async () => "first-edition", async () => {})).printing.image;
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
    const logged: WrongEdition[] = [];
    const rows = [row("1st Edition Holofoil"), row("Unlimited Holofoil"), row("Holofoil", "Paldea Evolved", "600")];
    const first = await resolveMoverImages(snapshot(rows), { cache: memory.cache, lookup: async () => stock, label, log: async entry => { logged.push(entry); }, now: () => new Date("2026-12-21T00:00:00Z") });
    assert.deepEqual(logged.map(entry => [entry.wanted, entry.shows, entry.tcgplayerId, entry.where]), [["unlimited", "first-edition", "500", "movers"]]);
    assert.deepEqual(first.snapshot.lists["7d-up"].map(item => item.imageUrl), [stock, undefined, stock]);
    assert.deepEqual(labels, [stock], "one check for the WOTC product, none for a modern card");
    const again = await resolveMoverImages(snapshot(rows), { cache: memory.cache, lookup: async () => { throw new Error("no lookups"); }, label: async () => { throw new Error("no checks"); }, log: async () => { throw new Error("logged when checked, not every run"); }, now: () => new Date("2026-12-22T00:00:00Z") });
    assert.deepEqual(again.snapshot.lists["7d-up"].map(item => item.imageUrl), [stock, undefined, stock], "the label is kept with the cached picture");
});

test("Movers: a failed photo check shows the placeholder and is tried again next run", async () => {
    const memory = memoryCache();
    const rows = [row("Unlimited Holofoil")];
    const first = await resolveMoverImages(snapshot(rows), { cache: memory.cache, lookup: async () => stock, label: async () => { throw new Error("offline"); }, log: async () => { throw new Error("no log for a failed check"); } });
    assert.equal(first.snapshot.lists["7d-up"][0]!.imageUrl, undefined);
    const second = await resolveMoverImages(snapshot(rows), { cache: memory.cache, lookup: async () => stock, label: async () => "unlimited", log: async () => { throw new Error("nothing wrong to log"); } });
    assert.equal(second.snapshot.lists["7d-up"][0]!.imageUrl, stock);
});

test("Find records both mismatched stock scans, without logging the same URL twice", async () => {
    for (const fallbackImage of [stock, stock + "?alternate"]) {
        const logged: WrongEdition[] = [];
        await withCatalogPhotoEditions([{ catalogId: "pkmnprices-77", name: "Testmon", set: "Jungle", number: "5/64", year: null, finishes: ["holo"], image: stock, fallbackImage }],
            undefined, async () => ({ firstEditionStamp: "present", artworkShadow: "present", copyrightNintendo99: "unreadable" }), "unlimited",
            async () => undefined, async entry => { logged.push(entry); });
        assert.deepEqual(logged.map(entry => entry.url), [...new Set([stock, fallbackImage])]);
    }
});

test("an inspected Shadowless scan shows for Shadowless only, and the page accepts it", () => {
    const pikachu = { name: "Pikachu", number: "58/102", set: "Base Set" };
    const shown = (["shadowless", "unlimited", "first-edition"] as const).map(edition => printingPhoto(pikachu, edition));
    assert.equal(new Set(shown).size, 3);
    for (const url of shown) assert.ok(url && isVerifiedCatalogPhoto(url));
    const choice = { ...pikachu, set: "Base Set (Shadowless)", edition: "shadowless" as const, image: stock };
    assert.deepEqual(catalogPhotosForEdition(choice, "any"), [shown[0]]);
    assert.deepEqual(catalogPhotosForEdition({ ...pikachu, edition: undefined }, "shadowless"), [shown[0]]);
});

test("every Base Set card has its own picture in each edition, except Machamp", () => {
    const names = [["Ivysaur", 30], ["Farfetch'd", 27], ["Nidoran ♂", 55], ["Nidoran M", 55], ["Pokemon Breeder", 76], ["Imposter Professor Oak", 73], ["Impostor Professor Oak", 73], ["Water Energy", 102]] as const;
    for (const [name, number] of names) for (const [edition, mark] of [["unlimited", "u"], ["shadowless", "s"]] as const) {
        const url = printingPhoto({ name, number: `${number}/102`, set: "Base Set" }, edition);
        assert.equal(url, `https://images.scrydex.com/pokemon/base1-${number}${mark}/large`);
        assert.ok(isVerifiedCatalogPhoto(url));
    }
    assert.equal(printingPhoto({ name: "Water Energy", number: "102/102", set: "Base Set" }, "first-edition"), "https://assets.tcgdex.net/en/base/base1/102/high.webp");
    for (const edition of ["unlimited", "shadowless"] as const) assert.equal(printingPhoto({ name: "Machamp", number: "8/102", set: "Base Set" }, edition), null);
    // Base Set 2 is another set.
    assert.equal(printingPhoto({ name: "Ivysaur", number: "44/130", set: "Base Set 2" }, "unlimited"), null);
});

test("a card its catalog has no photo of asks the other one, only when it was printed in one edition", async () => {
    const asked: string[] = [], other = "https://assets.tcgdex.net/en/me/30th/007/high.webp";
    const backup = async (card: { name: string }) => { asked.push(card.name); return other; };
    const cherrim = { name: "Cherrim", number: "007/128", set: "ME: 30th Celebration", image: null };
    assert.equal(await photoForPrinting(cherrim, null, { backup }), other);
    assert.equal(await photoForPrinting({ ...cherrim, image: stock }, null, { backup }), stock);
    assert.equal(await photoForPrinting(cherrim, null, { backup: async () => { throw new Error("down"); } }), null);
    assert.equal(await photoForPrinting({ name: "Parasect", number: "41/64", set: "Jungle", image: null }, "unlimited", { backup }), null, "its edition would be a guess");
    assert.deepEqual(asked, ["Cherrim"]);
});

test("one photo asked for by several lookups at once is looked at once", async t => {
    const before = process.env.OPENAI_API_KEY;
    process.env.OPENAI_API_KEY = "test";
    t.after(() => { if (before === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = before; });
    let downloads = 0;
    t.mock.method(globalThis, "fetch", async () => { downloads++; return new Response("", { status: 500 }); });
    const url = `https://images.pkmnprices.com/cards/${Date.now()}.webp`;
    const answers = await Promise.allSettled([readPhoto(url), readPhoto(url), readPhoto(url, new AbortController().signal)]);
    assert.deepEqual(answers.map(answer => answer.status), ["rejected", "rejected", "rejected"]);
    assert.equal(downloads, 1);
});

// A Jungle record's choices, found with no picture, as the live lookup returns them.
const foundChoices = () => printingOptions({ name: "Testmon", number: "5/64", set: "Jungle" }, undefined,
    async () => ({ candidates: [{ catalogId: "pkmnprices-77", provider: "PKMNPrices", name: "Testmon", set: "Jungle", number: "5/64", year: null, finishes: ["holo"] }] }) as never, undefined, async () => record);

test("choices come back before their pictures, and withPhotos waits for them", async () => {
    const found = await foundChoices();
    assert.deepEqual(waitingPhotos(found).map(item => item.index), [0, 1]);
    assert.deepEqual(waitingPhotos(found.slice(1)).map(item => item.index), [0], "a filtered list keeps its own pictures");
    const settled = await withPhotos(found);
    assert.deepEqual(waitingPhotos(settled), []);
    assert.deepEqual(settled, found, "no picture here, so nothing else changes");
});

test("the find route sends the choices, then each late picture; a page that can't read lines gets one full answer", async t => {
    let finish: () => void = () => {};
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const app = express().use(express.json()).use("/value", valueRoutes({ creditsLeft: async () => null, listed: async () => null, find: async () => {
        // The photo check waits on the gate, as a first look would on the AI.
        const options = await startPrintings([{ catalogId: "pkmnprices-77", provider: "PKMNPrices", name: "Testmon", set: "Jungle", number: "5/64", year: null, finishes: ["holo"], image: stock }],
            async () => record, async () => { await gate; return "first-edition"; }, async () => {});
        return { input: "testmon", options, target: null, notes: [], truncated: false };
    } } as never));
    const server = app.listen(0, "127.0.0.1"); t.after(() => { server.close(); server.closeAllConnections(); });
    await new Promise(done => server.once("listening", done));
    const post = (accept: string) => fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/value/find`,
        { method: "POST", headers: { "Content-Type": "application/json", Accept: accept }, body: JSON.stringify({ input: "testmon" }) });
    const reader = (await post("application/x-ndjson")).body!.pipeThrough(new TextDecoderStream()).getReader();
    const first = JSON.parse((await reader.read()).value!) as { found: { options: PrintingOption[] } };
    assert.deepEqual(first.found.options.map(option => [option.firstEdition, option.image, (option as { photo?: string }).photo]), [[false, null, "waiting"], [true, null, "waiting"]]);
    finish();
    let rest = "";
    for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) rest += chunk.value;
    assert.deepEqual(rest.trim().split("\n").map(line => JSON.parse(line)).sort((a, b) => a.index - b.index), [{ index: 0, image: null }, { index: 1, image: stock }]);
    // Pictures that are ready come with the choices, whatever the page asked for.
    for (const accept of ["application/json", "application/x-ndjson"]) {
        const answer = await (await post(accept)).json() as { options: PrintingOption[] };
        assert.deepEqual(answer.options.map(option => [option.image, "photo" in option]), [[null, false], [stock, false]]);
    }
});
