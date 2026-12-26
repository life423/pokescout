import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import type { CardPrinting } from "../../shared/card-sets.ts";
import type { SetInfo } from "../../server/search/catalog/card-sets.ts";
import { cardSearchRoutes } from "../../server/search/routes.ts";
import { createCardNames, createSetCards, createSetContents, createSuggestions } from "../../server/search/catalog/suggest.ts";

const SETS: SetInfo[] = [{ id: "base1", name: "Base Set", year: 1999, cardCount: { official: 102, total: 102 } }, { id: "base4", name: "Base Set 2", year: 2000, cardCount: { official: 130, total: 130 } },
    { id: "ecard1", name: "Expedition Base Set", year: 2002, cardCount: { official: 165, total: 165 } }, { id: "ecard2", name: "Aquapolis", year: 2003, cardCount: { official: 147, total: 186 } }];
const sets = async () => new Map(SETS.map(set => [set.id, set]));
const printing = (name: string, set: string, number: string, exact = true): CardPrinting => ({ id: `${set}-${number}`, name, set, year: 2000, number, image: `https://assets.tcgdex.net/${set}-${number}`, exact });
const contents = async (set: SetInfo) => ["1", "2", "3", "4"].map(number => printing("Card", set.name, number));
const printings = async ({ name }: { name?: unknown }) => [printing(String(name), "Base Set", "4/102"), printing(`Dark ${String(name)}`, "Team Rocket", "4/82", false), printing(String(name), "Base Set 2", "4/130")];
const cardNames = async () => [];
const slowly = () => new Promise<never>((_, reject) => { setTimeout(reject, 200); });

test("half a set's name offers that set, with its size and three of its cards", async () => {
    const { suggestions, partial } = await createSuggestions({ sets, contents, printings, cardNames })({ q: "aquap" });
    assert.equal(partial, undefined);
    assert.deepEqual(suggestions[0], { kind: "set", name: "Aquapolis", value: "Aquapolis", detail: "Set · 2003 · 186 cards", images: ["1", "2", "3"].map(number => `https://assets.tcgdex.net/Aquapolis-${number}`) });
});

test("the set that starts with the word comes before one that only holds it", async () => {
    const { suggestions } = await createSuggestions({ sets, contents, printings, cardNames })({ q: "base" });
    assert.deepEqual(suggestions.filter(item => item.kind === "set").map(item => item.name), ["Base Set", "Base Set 2", "Expedition Base Set"]);
});

test("half a Pokémon's name offers the one collectors look for first, counted by the sets it is really in", async () => {
    const { suggestions } = await createSuggestions({ sets, contents, printings, cardNames })({ q: "char" });
    assert.deepEqual({ ...suggestions[0], images: suggestions[0]!.images.length }, { kind: "card", name: "Charizard", value: "Charizard", detail: "In 2 sets", images: 1 });
    assert.ok(suggestions.some(item => /\d/.test(item.value) && item.images[0]?.startsWith("/favorites/")), "well-known cards come with their own picture");
});

test("a slow or broken catalog costs pictures, never the names", async () => {
    const slow = await createSuggestions({ sets, contents: slowly, printings: slowly, cardNames: slowly, wait: 20 })({ q: "aquap" });
    assert.deepEqual([slow.partial, slow.suggestions[0]?.name, slow.suggestions[0]?.images], [true, "Aquapolis", []]);
    const down = await createSuggestions({ sets: async () => { throw new Error("offline"); }, contents, printings, cardNames })({ q: "blast" });
    assert.deepEqual([down.partial, down.suggestions[0]?.name], [true, "Blastoise"]);
});

test("names of more than one word are offered, however their apostrophe is typed, with one lookup for each finished word", async () => {
    const asked: string[] = [], saved = new Map<string, unknown>(), card = (id: string, name: string) => ({ id, localId: id.split("-")[1], name, image: `https://assets.tcgdex.net/en/base/${id.replace("-", "/")}` });
    const names = createCardNames({ read: async key => saved.get(key) ?? null, write: async (key, value) => { saved.set(key, value); }, fetch: async url => { const word = new URL(url).searchParams.get("name")!; asked.push(word);
        return [card("base1-4", "Dark Charizard"), card("base4-4", "Dark Charizard"), card("base1-9", "Dark Charmeleon"), card("A1-1", "Dark Charjabug"), card("base1-7", "Rocket’s Mewtwo"), card("base4-7", "Rocket's Mewtwo"), card("base1-8", "Farfetch'd"), card("base4-8", "Galarian Farfetch'd"), card("base1-3", "Research (Dark Char)")].filter(({ name }) => name.toLowerCase().includes(word)); } }, sets);
    const suggest = createSuggestions({ sets, contents, printings, cardNames: names }), found = async (q: string) => (await suggest({ q })).suggestions.filter(item => !/\d\/\d/.test(item.value)).map(item => [item.name, item.detail]);
    assert.deepEqual(await found("dark char"), [["Dark Charizard", "In 2 sets"], ["Dark Charmeleon", "In 1 set"]]);
    assert.deepEqual(await found("dark charm"), [["Dark Charmeleon", "In 1 set"]]);
    assert.deepEqual(asked, ["dark"]);
    for (const typed of ["rockets mew", "Rocket's mew", "rocket’s mewtwo"]) assert.deepEqual(await found(typed), [["Rocket's Mewtwo", "In 2 sets"]]);
    assert.ok((await found("farfetchd")).some(([name]) => name === "Galarian Farfetch'd"));
});

test("one letter asks for nothing", async () => {
    assert.deepEqual(await createSuggestions({ sets: slowly, contents, printings, cardNames })({ q: "a" }), { suggestions: [] });
});

test("a set's rarest cards lead, then the rest by number, and it is read once", async () => {
    const saved = new Map<string, unknown>(), asked: string[] = [];
    const read = createSetContents({ read: async key => saved.get(key) ?? null, write: async (key, value) => { saved.set(key, value); },
        fetch: async url => { asked.push(url); return { cards: [["H1", "Ampharos"], ["2", "Arcanine"], ["10", "Drowzee"], ["149", "Lugia"], ["1", "Ampharos"]].map(([localId, name]) => ({ id: `ecard2-${localId}`, localId, name, image: `https://assets.tcgdex.net/en/ecard/ecard2/${localId}` })) }; } });
    const aquapolis = SETS[3]!, found = await read(aquapolis, AbortSignal.timeout(1000));
    assert.deepEqual(found.map(card => card.number), ["149/147", "1/147", "2/147", "10/147", "H1"]);
    await read(aquapolis, AbortSignal.timeout(1000));
    assert.equal(asked.length, 1);
});

test("opening a set's cards puts the most valuable first; typing never asks the paid catalog", async () => {
    const asked: string[] = [], cards = [printing("Kingdra", "Aquapolis", "148/147"), printing("Lugia", "Aquapolis", "149/147"), printing("Drowzee", "Aquapolis", "74/147")];
    const get = async (path: string) => { asked.push(path); return { data: path.startsWith("/sets") ? [{ id: 9, name: "Aquapolis" }] : [{ id: 2, name: "Lugia", number: "149/147" }, { id: 7, name: "Missing", number: "7/147" }, { id: 3, name: "Drowzee", number: "074/147" }] }; };
    const setCards = createSetCards({ sets, contents: async () => cards, get });
    assert.deepEqual((await setCards({ set: "aquapolis" })).cards.map(card => card.name), ["Kingdra", "Lugia", "Drowzee"]);
    assert.equal(asked.length, 0);
    assert.deepEqual((await setCards({ set: "aquapolis", priced: "1" })).cards.map(card => card.name), ["Lugia", "Drowzee", "Kingdra"]);
    const offline = await createSetCards({ sets, contents: async () => cards, get: async () => { throw new Error("no credit"); } })({ set: "Aquapolis", priced: "1" });
    assert.deepEqual([offline.partial, offline.cards.length], [true, 3]);
    const slow = await createSetCards({ sets, contents: async () => cards, get: slowly, wait: 20 })({ set: "Aquapolis", priced: "1" });
    assert.deepEqual([slow.partial, slow.cards.length], [true, 3]);
    assert.deepEqual(await setCards({ set: "No such set" }), { cards: [] });
});

test("a short set name means the full one, unless another set has exactly that name", async () => {
    const setCards = createSetCards({ sets, contents, get: async () => ({ data: [] }) });
    assert.equal((await setCards({ set: "Expedition" })).cards[0]?.set, "Expedition Base Set");
    assert.equal((await setCards({ set: "Base Set" })).cards[0]?.set, "Base Set");
});

test("both routes answer with nothing when they fail", async t => {
    const down = async () => { throw new Error("offline"); };
    const server = express().use("/api/card-search", cardSearchRoutes({ suggest: down, cardsOf: down })).listen(0, "127.0.0.1");
    t.after(() => server.close());
    await once(server, "listening");
    const ask = async (path: string) => { const answer = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/card-search/${path}`); return [answer.status, await answer.json()]; };
    assert.deepEqual(await ask("suggest?q=aqua"), [200, { suggestions: [], partial: true }]);
    assert.deepEqual(await ask("set-cards?set=aquapolis"), [200, { cards: [], partial: true }]);
});
