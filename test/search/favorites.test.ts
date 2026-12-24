import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import catalog from "../../client/src/popular-cards.json" with { type: "json" };
import { drawFavorites } from "../../client/src/components/find/favorites.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";

test("every favorite has a distinct local scan and a searchable printing", async () => {
    assert.equal(catalog.cards.length, 200);
    const printings = new Set<string>();
    const photos = await Promise.all(catalog.cards.map(async ({ id, name, set, number, finish }) => {
        assert.match(id, /^[\w-]+$/);
        assert.ok(set && number && number !== "0");
        const parsed = parseCardSearch({ name, set, number, finish });
        printings.add(JSON.stringify([parsed.name, parsed.set, parsed.number]));
        const bytes = await readFile(new URL(`../../client/public/favorites/${id}.png`, import.meta.url));
        assert.equal(bytes.toString("hex", 0, 8), "89504e470d0a1a0a");
        return createHash("sha256").update(bytes).digest("hex");
    }));
    assert.equal(printings.size, 200);
    assert.equal(new Set(photos).size, 200);
});

test("all 200 cards can lead a row and Shuffle changes every name", () => {
    const { cards } = catalog;
    cards.forEach((card, index) => {
        const first = drawFavorites([], () => (index + 0.5) / cards.length);
        assert.equal(first[0]?.id, card.id);
        const second = drawFavorites(first, () => 0);
        assert.equal(first.length, 3);
        assert.equal(second.length, 3);
        assert.equal(new Set([...first, ...second].map(c => c.name)).size, 6);
    });
});
