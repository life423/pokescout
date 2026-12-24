import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createCardPeek } from "../../server/search/card-peek.ts";
import { cardSearchRoutes } from "../../server/search/routes.ts";
import type { CatalogChoice } from "../../shared/search-plan.ts";

const FIRST = "https://assets.tcgdex.net/en/base/base2/11/low.webp", UNLIMITED = "https://images.pkmnprices.com/cards/a.webp";
const card = { catalogId: "base2-11", name: "Snorlax", set: "Jungle", number: "11/64", year: 1999, finishes: ["holo"], image: FIRST, sourceUrl: "" } as CatalogChoice;
const matched = (...candidates: CatalogChoice[]) => ({ status: candidates.length === 1 ? "matched" as const : "ambiguous" as const, candidates, truncated: false });
const none = { reference: (choice: CatalogChoice) => choice, backup: async () => undefined };

test("typing uses the free catalog and saved readings only, and shows a photo only as the edition it is", async () => {
    const asked: unknown[] = [];
    const peek = createCardPeek({ ...none, catalog: async (_query, options) => { asked.push(options?.preferred); return matched(card); },
        saved: async () => "first-edition", label: async () => assert.fail("typing never pays for a look") });
    const found = await peek({ name: "Snorlax", number: "11/64" });
    assert.deepEqual(asked, [null]);
    assert.deepEqual(found!.photos, { "first-edition": [FIRST] });
    assert.deepEqual(found!.art, { url: FIRST, edition: "first-edition" });
});

test("a photo nobody has read stays art, and opening the editions reads both catalogs' photos", async () => {
    const saved = async () => null;
    const typing = await createCardPeek({ ...none, catalog: async () => matched(card), saved })({ name: "Snorlax", set: "Jungle" });
    assert.deepEqual([typing!.photos, typing!.art], [{}, { url: FIRST }]);
    const full = await createCardPeek({ ...none, saved, catalog: async (_query, options) => { assert.ok(!("preferred" in options!)); return matched({ ...card, image: UNLIMITED, provider: "PKMNPrices" }); },
        backup: async () => FIRST, label: async url => url === FIRST ? "first-edition" : "unlimited" })({ name: "Snorlax", set: "Jungle", full: "1" });
    assert.deepEqual(full!.photos, { "first-edition": [FIRST], unlimited: [UNLIMITED] });
});

test("no card is shown when more than one fits, or when only a name is known", async () => {
    const peek = createCardPeek({ ...none, catalog: async () => matched(card, { ...card, catalogId: "other" }) });
    assert.equal(await peek({ name: "Charizard", number: "4/102" }), null);
    assert.equal(await createCardPeek({ catalog: async () => assert.fail("a name alone isn't looked up") })({ name: "Charizard" }), null);
});

test("a card filed apart as Shadowless is one card, with each edition's own picture and record", async () => {
    const base = { ...card, name: "Poliwhirl", set: "Base Set", number: "038/102", finishes: ["non-holo"], provider: "PKMNPrices" } as CatalogChoice;
    const pair = [{ ...base, catalogId: "pkmnprices-2", set: "Base Set (Shadowless)", edition: "shadowless", image: "https://images.pkmnprices.com/cards/bare.webp" },
        { ...base, catalogId: "pkmnprices-1", image: UNLIMITED }] as CatalogChoice[];
    const found = await createCardPeek({ ...none, catalog: async () => matched(...pair), label: async url => url === UNLIMITED ? "unlimited" : "shadowless" })({ name: "Poliwhirl", number: "38/102", full: "1" });
    assert.deepEqual([found!.catalogId, found!.set, found!.edition, found!.records], ["pkmnprices-1", "Base Set", undefined, { shadowless: "pkmnprices-2" }]);
    assert.deepEqual(found!.photos, { shadowless: ["https://images.pkmnprices.com/cards/bare.webp"], unlimited: [UNLIMITED] });
});

test("when the fuller lookup can't settle the card, the one found while typing stays", async () => {
    const found = await createCardPeek({ ...none, label: async () => "first-edition",
        catalog: async (_query, options) => "preferred" in options! ? matched(card) : matched(card, { ...card, catalogId: "other", set: "Fossil" }) })({ name: "Snorlax", number: "11/64", full: "1" });
    assert.deepEqual(found!.photos, { "first-edition": [FIRST] });
});

test("our own reviewed pictures come back with their exact edition and finish", async () => {
    const url = `/catalog/images/${"a".repeat(64)}.webp`;
    const peek = createCardPeek({ ...none, saved: async () => null, catalog: async () => matched({ ...card, finishes: ["holo", "non-holo"] }),
        reference: (choice, edition, finish) => edition === "unlimited" && finish === "holo" ? { ...choice, referenceImage: { url, edition: "unlimited", finish: "holo" } } : choice });
    assert.deepEqual((await peek({ name: "Snorlax", number: "11/64" }))!.scans, [{ edition: "unlimited", finish: "holo", url }]);
});

test("the route answers a failed lookup as no card and refuses an oversized name", async t => {
    const app = express().use("/api/card-search", cardSearchRoutes({ peek: createCardPeek({ catalog: async () => { throw new Error("catalog down"); } }) }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => server.close());
    const get = (query: string) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search/peek?${query}`);
    const down = await get("name=Snorlax&number=11/64");
    assert.deepEqual([down.status, await down.json()], [200, { card: null }]);
    assert.equal((await get(`name=${"a".repeat(200)}&number=1`)).status, 400);
});
