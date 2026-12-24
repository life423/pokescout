import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { createCardSets } from "../../server/search/card-sets.ts";
import { cardSearchRoutes } from "../../server/search/routes.ts";

const sets: Record<string, object[]> = {
    1999: [{ id: "base1", name: "Base Set", cardCount: { official: 102 } }], 2000: [{ id: "base5", name: "Team Rocket", cardCount: { official: 82 } }, { id: "base4", name: "Base Set 2", cardCount: { official: 130 } }],
    2024: [{ id: "A1", name: "Genetic Apex", cardCount: { official: 226 } }], 2025: [{ id: "sv03.5", name: "151", cardCount: { official: 165 } }] };
const card = (id: string, localId: string, name: string, image = true) => ({ id, localId, name, ...(image && { image: `https://assets.tcgdex.net/en/x/${id.slice(0, id.lastIndexOf("-"))}/${localId}` }) });
const cards = [card("sv03.5-006", "006", "Charizard ex"), card("base5-4", "4", "Dark Charizard"), card("base1-4", "4", "Charizard"), card("base4-4", "4", "Charizard", false),
    card("A1-036", "036", "Charizard ex"), card("gone-1", "1", "Charizard"), card("base1-5", "5", "Charizardite")];
function catalog() {
    const asked: string[] = [], saved = new Map<string, unknown>();
    const lookup = createCardSets({ now: () => new Date("2025-06-01"), read: async key => saved.get(key) ?? null, write: async (key, value) => { saved.set(key, value); },
        fetch: async url => {
            asked.push(url);
            const { pathname, searchParams } = new URL(url);
            return pathname.endsWith("/series/tcgp") ? { sets: [{ id: "A1" }] } : pathname.endsWith("/sets") ? sets[searchParams.get("releaseDate")!] ?? [] : cards;
        } });
    return { asked, saved, lookup };
}

test("every printed set the card is in, oldest first, with the phone game's cards left out", async () => {
    const { lookup, asked } = catalog();
    const found = await lookup({ name: "Charizard" });
    assert.deepEqual(found.map(({ name, set, year, number, exact }) => [name, set, year, number, exact]), [["Charizard", "Base Set", 1999, "4/102", true],
        ["Dark Charizard", "Team Rocket", 2000, "4/82", false], ["Charizard", "Base Set 2", 2000, "4/130", true], ["Charizard ex", "151", 2025, "6/165", false]]);
    assert.equal(found[0]!.image, "https://assets.tcgdex.net/en/x/base1/4/low.webp");
    assert.equal(found[2]!.image, undefined);
    const first = asked.length;
    await lookup({ name: "charizard" });
    assert.equal(asked.length, first, "the same name is asked for once");
    assert.deepEqual((await lookup({ name: "Dark Charizard" })).map(({ set, exact }) => [set, exact]), [["Team Rocket", true]]);
    assert.equal(asked.length, first + 1, "the sets are read once");
});

test("a half-typed name finds nothing and is not saved", async () => {
    const { lookup, saved, asked } = catalog();
    assert.deepEqual(await lookup({ name: "ch" }), []);
    assert.equal(asked.length, 0);
    assert.deepEqual(await lookup({ name: "chariz" }), []);
    assert.deepEqual([...saved.keys()].filter(key => key.includes("name-printings")), []);
});

test("the sets route answers with nothing when the catalog is down", async t => {
    const app = express().use("/api/card-search", cardSearchRoutes({ sets: async ({ name }) => { if (name === "Down") throw new Error("offline"); return [{ id: "base1-4", name: "Charizard", set: "Base Set", year: 1999, number: "4/102", exact: true }]; } }));
    const server = app.listen(0, "127.0.0.1");
    t.after(() => server.close());
    await once(server, "listening");
    const ask = (name: string) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search/sets?name=${name}`);
    const found = await ask("Charizard");
    assert.equal(found.headers.get("cache-control"), "no-store");
    assert.equal(((await found.json()) as { cards: unknown[] }).cards.length, 1);
    const down = await ask("Down");
    assert.deepEqual([down.status, await down.json()], [200, { cards: [] }]);
});

test("a card the catalog has no picture of shows its backup scan, also in an answer saved without one", async () => {
    const entry = { id: "sm3.5-1", name: "Bulbasaur", set: "Shining Legends", year: 2017, number: "1/73", exact: true };
    const lookup = createCardSets({ now: () => new Date("2025-06-01"), read: async key => key.includes("name-printings") ? [entry] : null, write: async () => {}, fetch: async () => assert.fail("the answer is saved") });
    assert.deepEqual(await lookup({ name: "Bulbasaur" }), [{ ...entry, image: "https://images.pokemontcg.io/sm35/1.png" }]);
});
