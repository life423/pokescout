import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import seed from "../../client/src/popular-cards.json" with { type: "json" };
import { createFavorites } from "../../server/favorites.ts";

test("favorites refresh once per Central day, survive a restart and retain the last complete ranking on failure", async () => {
    let now = Date.parse(seed.asOf + "T21:00:00Z");
    const directory = path.join(isolatedDataDir, "rotation");
    const scan = await readFile(new URL("../../client/public/favorites/me6-138.png", import.meta.url));
    let requests = 0, downloads = 0, mode = "ok";
    const request: typeof fetch = async url => {
        requests++;
        const address = new URL(String(url));
        if (address.hostname === "api.tcgdex.net") return Response.json([{ name: "Test Set", cardCount: { official: 200 } }]);
        if (address.hostname === "cdn.pooka.app") {
            downloads++;
            return new Response(mode === "broken" ? "invalid" : scan);
        }
        assert.equal(address.hostname, "pooka.app");
        if (mode === "offline") return new Response("", { status: 503 });
        const page = Number(address.searchParams.get("page") ?? "1");
        const start = (page - 1) * 24;
        return new Response(seed.cards.slice(start, start + 24).map((card, i) => {
            const rank = start + i + 1;
            const id = rank === 1 ? (mode === "broken" ? "new-2" : "new-1") : card.id;
            return `<div class="tile" data-num="${rank}" data-group="Common">
                <span class="rank">${rank}</span><img src="https://cdn.pooka.app/card/en-${id}.png?size=small">
                <span class="tile-name">Sample ${rank}</span><div class="tile-sub"><span>Test Set</span></div></div>`;
        }).join(""));
    };
    const open = () => createFavorites({ directory, now: () => now, request });
    const signal = new AbortController().signal;
    const favorites = await open();
    await favorites.refresh(signal);
    assert.equal(requests, 0, "no network on a fresh snapshot");
    now += 86_400_000;
    await Promise.all([favorites.refresh(signal), favorites.refresh(signal)]);
    assert.equal(requests, 11, "one set index, nine ranking pages and just the new scan");
    assert.equal(favorites.catalog().cards.length, 200);
    assert.equal(favorites.catalog().cards[0].number, "1/200");
    assert.deepEqual(favorites.photo("new-1"), scan);
    const restarted = await open();
    await restarted.refresh(signal);
    assert.equal(requests, 11);
    assert.deepEqual(restarted.catalog(), favorites.catalog());
    now += 86_400_000;
    for (mode of ["offline", "broken"]) {
        await assert.rejects(restarted.refresh(signal));
        assert.deepEqual(restarted.catalog(), favorites.catalog());
        assert.deepEqual((await open()).catalog(), favorites.catalog());
    }
    mode = "ok";
    await restarted.refresh(signal);
    assert.equal(downloads, 2, "one downloaded, one rejected and the existing image was reused");
    assert.notEqual(restarted.catalog().asOf, favorites.catalog().asOf);
});
