import assert from "node:assert/strict";
import test from "node:test";
import { HUNT_SEARCHES, keepLooking } from "../../client/src/components/flips/hunt.ts";
import type { FlipMarket } from "../../shared/calculators/market.ts";

const batches = (last: number, change: Partial<Record<string, Partial<FlipMarket>>> = {}) => {
    const asked: string[] = [];
    return { asked, load: async (query: string): Promise<FlipMarket> => {
        asked.push(query);
        const batch = Number(query.split(" ")[2] ?? 1);
        return { label: query, cards: [], ...(batch < last && { next: `Popular cards ${batch + 1}` }), ...change[query] };
    } };
};
const look = (from: number, load: (query: string) => Promise<FlipMarket>, flip = "") => keepLooking({ from, load, hasFlip: ({ label }) => label === flip, onSearch: () => {} });

test("keeps looking until a batch has a flip, and stops there", async () => {
    const { asked, load } = batches(10);
    assert.deepEqual(await look(1, load, "Popular cards 3"), { found: "Popular cards 3" });
    assert.deepEqual(asked, ["Popular cards", "Popular cards 2", "Popular cards 3"]);
});
test("one press runs a limited number of searches and can carry on", async () => {
    const { asked, load } = batches(10);
    assert.deepEqual(await look(2, load), { found: null, next: 2 + HUNT_SEARCHES, cutShort: false });
    assert.equal(asked.length, HUNT_SEARCHES);
});
test("ends with the last batch, and stops when a search is cut short", async () => {
    assert.deepEqual(await look(1, batches(2).load), { found: null, next: null, cutShort: false });
    const { asked, load } = batches(10, { "Popular cards 2": { partial: true } });
    assert.deepEqual(await look(1, load), { found: null, next: 2, cutShort: true });
    assert.equal(asked.length, 2);
});
