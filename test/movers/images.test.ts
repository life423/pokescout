import { test } from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FIRST_FILL_CAP, LOOKUP_CAP, MISS_RETRY_MS, missingImages, pkmnPricesImageLookup, resolveMoverImages, shownIds, type ImageCache, type ImageCacheDocument } from "../../server/movers/images.ts";
import { backfillMoverImages } from "../../server/movers/schedule.ts";
import type { MoverRow, MoversSnapshot } from "../../shared/movers/types.ts";
import { emptyLists } from "../../shared/movers/types.ts";
import { Thumb } from "../../client/src/components/movers/Thumb.tsx";
import type { MoversStore } from "../../server/movers/store.ts";

// No provider calls here: every lookup is a stub.
// tsx compiles the client's JSX with the classic runtime, which expects a global React.
(globalThis as { React?: typeof React }).React = React;

const image = (n: number) => `https://images.pkmnprices.com/cards/${String(n).padStart(16, "0")}.webp`;
function row(id: number, price = 30): MoverRow {
    return { tcgplayerId: String(id), name: `Card ${id}`, set: "Set", number: String(id), printing: "Holofoil", price, previousPrice: price - 5,
        changePct: 10, changeUsd: 5, sales7d: 5, sales30d: 10 };
}
function snapshot(rows: Partial<Record<keyof MoversSnapshot["lists"], MoverRow[]>>): MoversSnapshot {
    return { version: 1, generatedAt: "2026-12-20T13:00:00.000Z", source: "justtcg", lists: { ...emptyLists(), ...rows }, requestsUsed: 84 };
}
function memoryCache(document: ImageCacheDocument = { version: 1, entries: {} }) {
    const saves: ImageCacheDocument[] = [];
    const cache: ImageCache = { async load() { return structuredClone(document); }, async save(next) { document = structuredClone(next); saves.push(document); } };
    return { cache, saves, current: () => document };
}
const now = () => new Date("2026-12-21T00:00:00.000Z");

test("the PKMNPrices lookup asks for one row by TCGplayer id and keeps only its own CDN", async () => {
    const paths: string[] = [];
    const lookup = pkmnPricesImageLookup(async path => {
        paths.push(path);
        const id = new URLSearchParams(path.split("?")[1]).get("tcg_player_id");
        if (id === "1") return { data: [{ id: 9, tcg_player_id: 1, image_url: image(1) }] };
        if (id === "2") return { data: [{ id: 9, tcg_player_id: 2, image_url: "https://evil.example/x.webp" }] };
        if (id === "3") return { data: [{ id: 9, tcg_player_id: 4, image_url: image(4) }] };
        return { data: [] };
    });
    assert.equal(await lookup("1"), image(1));
    assert.equal(await lookup("2"), null, "an image off the provider CDN is refused");
    assert.equal(await lookup("3"), null, "a row for another product is not this card");
    assert.equal(await lookup("5"), null);
    assert.equal(paths[0], "/cards?tcg_player_id=1&per_page=1&page=1", "one row, one credit at most");
    await assert.rejects(pkmnPricesImageLookup(async () => ({ error: "x" }))("1"));
});

test("only cards the page can show are looked up: the first 100 at each price floor, once each", () => {
    const cheap = Array.from({ length: 150 }, (_, i) => row(i + 1, 25));
    const dear = Array.from({ length: 20 }, (_, i) => row(1000 + i, 600));
    const ids = shownIds(snapshot({ "7d-up": [...cheap, ...dear], "24h-up": cheap.slice(0, 10) }));
    assert.equal(ids.length, 120, "100 at $20 plus the 20 shown at $500 and up; the 24h list repeats cards");
    assert.ok(!ids.includes("101"), "the 101st cheap card is never shown");
    assert.ok(ids.includes("1019"));
});

test("pictures are cached by card: hits kept, misses retried after a week, failures retried next run", async () => {
    const rows = [row(1), row(2), row(3)];
    const memory = memoryCache();
    let calls: string[] = [];
    const lookup = async (id: string) => { calls.push(id); if (id === "3") throw new Error("down"); return id === "1" ? image(1) : null; };
    const first = await resolveMoverImages(snapshot({ "7d-up": rows }), { cache: memory.cache, lookup, now });
    assert.deepEqual(calls.sort(), ["1", "2", "3"]);
    assert.equal(first.snapshot.lists["7d-up"][0]!.imageUrl, image(1));
    assert.equal(first.snapshot.lists["7d-up"][1]!.imageUrl, undefined, "no picture keeps the placeholder");
    assert.deepEqual({ found: first.counts.found, missed: first.counts.missed, failed: first.counts.failed }, { found: 1, missed: 1, failed: 1 });
    assert.equal(memory.current().entries["3"], undefined, "a failed lookup isn't cached");
    assert.equal(first.snapshot.generatedAt, "2026-12-20T13:00:00.000Z");

    calls = [];
    await resolveMoverImages(snapshot({ "7d-up": rows }), { cache: memory.cache, lookup, now: () => new Date(now().getTime() + MISS_RETRY_MS - 60_000) });
    assert.deepEqual(calls, ["3"], "within the week only the failure is tried again");

    calls = [];
    await resolveMoverImages(snapshot({ "7d-up": rows }), { cache: memory.cache, lookup, now: () => new Date(now().getTime() + MISS_RETRY_MS + 60_000) });
    assert.deepEqual(calls.sort(), ["2", "3"], "after a week the miss is tried again; the hit never is");
});

test("a run looks up at most 150 cards, or 700 while the cache is mostly empty", async () => {
    const rows = Array.from({ length: 100 }, (_, i) => row(i + 1));
    const lists = { "24h-up": rows, "24h-down": rows.map(r => row(Number(r.tcgplayerId) + 100)), "7d-up": rows.map(r => row(Number(r.tcgplayerId) + 200)),
        "7d-down": rows.map(r => row(Number(r.tcgplayerId) + 300)), "30d-up": rows.map(r => row(Number(r.tcgplayerId) + 400)), "30d-down": rows.map(r => row(Number(r.tcgplayerId) + 500)) };
    const memory = memoryCache();
    let calls = 0;
    const lookup = async (id: string) => { calls++; return image(Number(id)); };
    const first = await resolveMoverImages(snapshot(lists), { cache: memory.cache, lookup, now });
    assert.equal(first.counts.cap, FIRST_FILL_CAP);
    assert.equal(calls, 600, "the first fill covers all 600 shown cards");
    assert.equal(first.counts.deferred, 0);

    // A later day: 200 new cards among 600 shown, cache mostly full, so the normal cap applies.
    const fresh = { ...lists, "30d-up": rows.map(r => row(Number(r.tcgplayerId) + 900)), "30d-down": rows.map(r => row(Number(r.tcgplayerId) + 1000)) };
    calls = 0;
    const later = await resolveMoverImages(snapshot(fresh), { cache: memory.cache, lookup, now });
    assert.equal(later.counts.cap, LOOKUP_CAP);
    assert.equal(calls, LOOKUP_CAP);
    assert.equal(later.counts.deferred, 50, "the rest wait for the next run");
});

test("the boot fill adds pictures to the saved lists without a JustTCG scan, and saves only when something changed", async () => {
    let saved: MoversSnapshot | null = snapshot({ "7d-up": [row(1), row(2)] });
    let saves = 0;
    const store: MoversStore = { async load() { return saved; }, async save(next) { saved = next; saves++; } };
    const memory = memoryCache();
    const lookup = async (id: string) => id === "1" ? image(1) : null;
    assert.ok(missingImages(saved!));
    const counts = await backfillMoverImages(store, { images: { cache: memory.cache, lookup }, now });
    assert.equal(counts?.found, 1);
    assert.equal(saves, 1);
    assert.equal(saved!.lists["7d-up"][0]!.imageUrl, image(1));
    assert.equal(saved!.requestsUsed, 84, "the snapshot is the same scan");
    // Card 2 has no picture: a second boot reads the cached miss and saves nothing.
    await backfillMoverImages(store, { images: { cache: memory.cache, lookup }, now });
    assert.equal(saves, 1);
});

test("the page shows the picture when a row has one, and the placeholder when it doesn't", () => {
    const withImage = renderToStaticMarkup(createElement(Thumb, { className: "thumb", src: image(1) }));
    assert.match(withImage, /<img src="https:\/\/images\.pkmnprices\.com\/cards\/0+1\.webp" alt="" loading="lazy" decoding="async"\/>/);
    const without = renderToStaticMarkup(createElement(Thumb, { className: "thumb" }));
    assert.doesNotMatch(without, /<img/);
    assert.match(without, /aria-hidden="true"/);
    assert.doesNotMatch(renderToStaticMarkup(createElement(Thumb, { className: "thumb", src: "javascript:alert(1)" })), /<img/);
});

test("a list asks for the small scan first, the open card for the large one", () => {
    const source = (large: boolean, src: string) => /src="([^"]+)"/.exec(renderToStaticMarkup(createElement(Thumb, { className: "thumb", src, large })))![1];
    for (const [large, small] of [["https://assets.tcgdex.net/en/swsh/swsh7/215/high.webp", "https://assets.tcgdex.net/en/swsh/swsh7/215/low.webp"],
        ["https://images.scrydex.com/pokemon/base1-4u/large", "https://images.scrydex.com/pokemon/base1-4u/small"],
        ["https://images.pokemontcg.io/sm35/1_hires.png", "https://images.pokemontcg.io/sm35/1.png"], [image(1), image(1)]] as const) {
        assert.equal(source(false, large), small);
        assert.equal(source(true, large), large);
    }
});

test("a run stops early when every lookup fails, and the scheduler tries the fill again at its next check", async () => {
    const rows = Array.from({ length: 40 }, (_, i) => row(i + 1));
    let calls = 0, refuse = true;
    const lookup = async (id: string) => { calls++; if (refuse) throw new Error("SPENDING DISABLED"); return image(Number(id)); };
    const stopped = await resolveMoverImages(snapshot({ "7d-up": rows }), { cache: memoryCache().cache, lookup, now, concurrency: 1 });
    assert.equal(calls, 8, "eight refusals in a row end the run");
    assert.equal(stopped.counts.deferred, 32);

    // Started on a fresh revision that doesn't own spending yet: the first check fails, a later one fills.
    let saved: MoversSnapshot | null = { ...snapshot({ "7d-up": rows }), generatedAt: "2026-12-20T13:00:00.000Z" };
    const store: MoversStore = { async load() { return saved; }, async save(next) { saved = next; } };
    const memory = memoryCache();
    const { startMoversSchedule } = await import("../../server/movers/schedule.ts");
    const schedule = startMoversSchedule({ env: { MOVERS_ENABLED: "true" }, store, now: () => new Date("2026-12-20T20:00:00Z"), checkEveryMs: 3_600_000,
        run: async () => { throw new Error("no scan expected: today's snapshot exists"); }, images: { cache: memory.cache, lookup }, log: { info() {}, warn() {} } });
    await schedule.check();
    assert.ok(!saved!.lists["7d-up"][0]!.imageUrl);
    refuse = false;
    await schedule.check();
    assert.equal(saved!.lists["7d-up"][0]!.imageUrl, image(1));
    calls = 0;
    await schedule.check();
    assert.equal(calls, 0, "filled: later checks do nothing");
    schedule.stop();
});

test("a long fill saves its progress as it goes, and a failed fill is retried soon without waiting for the clock", async () => {
    const rows = Array.from({ length: 60 }, (_, i) => row(i + 1));
    const memory = memoryCache();
    await resolveMoverImages(snapshot({ "7d-up": rows }), { cache: memory.cache, lookup: async id => image(Number(id)), now });
    assert.ok(memory.saves.length >= 3, `progress saved mid-fill (${memory.saves.length} saves)`);

    let saved: MoversSnapshot | null = snapshot({ "7d-up": rows.slice(0, 3) });
    const store: MoversStore = { async load() { return saved; }, async save(next) { saved = next; } };
    let refuse = true;
    const { startMoversSchedule } = await import("../../server/movers/schedule.ts");
    const schedule = startMoversSchedule({ env: { MOVERS_ENABLED: "true" }, store, now: () => new Date("2026-12-20T20:00:00Z"), checkEveryMs: 3_600_000, retryMs: 20,
        run: async () => { throw new Error("no scan expected"); }, images: { cache: memoryCache().cache, lookup: async id => { if (refuse) throw new Error("no lease"); return image(Number(id)); } },
        log: { info() {}, warn() {} } });
    await schedule.check();
    refuse = false;
    for (let i = 0; i < 50 && !saved!.lists["7d-up"][0]!.imageUrl; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(saved!.lists["7d-up"][0]!.imageUrl, image(1), "the retry filled the pictures");
    schedule.stop();
});
