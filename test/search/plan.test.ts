import assert from "node:assert/strict";
import test from "node:test";
import { createSearchPlanner } from "../../server/search/plan.ts";
import { SearchInputError } from "../../server/search/card-search.ts";
import { StorageUnavailableError } from "../../server/storage/config.ts";
import type { SearchInterpretation } from "../../shared/search-interpretation.ts";

const interpreted: SearchInterpretation = { input: "1999 Charizard holo", criteria: { name: "Charizard", finish: "holo" }, year: 1999, source: "ai", ambiguous: ["set", "number", "edition"], notes: [] };
const card = { catalogId: "base1-4", name: "Charizard", number: "4/102", set: "Base Set", year: 1999, finishes: ["holo" as const], sourceUrl: "https://api.tcgdex.net/v2/en/cards/base1-4" };
test("AI criteria use catalog evidence and preserve edition ambiguity", async () => {
    const prepare = createSearchPlanner({ interpret: async () => interpreted, catalog: async query => {
        assert.equal(query.year, 1999); assert.equal(query.name, "Charizard"); return { status: "matched", candidates: [card], truncated: false };
    } });
    const result = await prepare({ input: interpreted.input });
    assert.equal(result.criteria.number, "4/102"); assert.equal(result.criteria.set, "Base Set");
    assert.equal(result.criteria.edition, "any"); assert.equal(result.requiresReview, true);
    assert.match(result.notes.join(" "), /Shadowless/);
});
test("explicit form fields override AI and invalid fields stop before AI", async () => {
    let calls = 0;
    const prepare = createSearchPlanner({ interpret: async () => { calls++; return interpreted; }, catalog: async query => {
        assert.equal(query.number, "4/102"); assert.equal(query.finish, "reverse-holo"); return { status: "not-found", candidates: [], truncated: false };
    } });
    await assert.rejects(prepare({ input: interpreted.input, overrides: { grader: "fake" } }), SearchInputError);
    assert.equal(calls, 0);
    const result = await prepare({ input: interpreted.input, overrides: { number: "4/102", finish: "reverse-holo", edition: "shadowless" } });
    assert.equal(result.criteria.edition, "shadowless"); assert.equal(result.criteria.finish, "reverse-holo");
});
test("ambiguous catalog never auto-picks a card; storage failures propagate", async () => {
    const prepare = createSearchPlanner({ interpret: async () => interpreted, catalog: async () => ({ status: "ambiguous", candidates: [card, { ...card, catalogId: "other", set: "Other" }], truncated: true }) });
    const result = await prepare({ input: interpreted.input });
    assert.equal(result.criteria.number, ""); assert.equal(result.criteria.set, ""); assert.equal(result.choices.length, 2);
    const failed = createSearchPlanner({ interpret: async () => interpreted, catalog: async () => { throw new StorageUnavailableError(); } });
    await assert.rejects(failed({ input: interpreted.input }), StorageUnavailableError);
});
test("name-only searches remain direct with no confirmation", async () => {
    const prepare = createSearchPlanner({ interpret: async () => ({ ...interpreted, input: "Charizard", criteria: { name: "Charizard" }, year: null, source: "local" }),
        catalog: async () => ({ status: "skipped", candidates: [], truncated: false }) });
    const result = await prepare({ input: "Charizard" });
    assert.equal(result.requiresReview, false); assert.equal(result.criteria.name, "Charizard");
});

test("1999 mewtwo unlimited preserves inclusive total-price overrides through catalog resolution", async () => {
    const input = "1999 mewtwo unlimited";
    const prepare = createSearchPlanner({ interpret: async value => {
        assert.equal(value, input);
        return { ...interpreted, input, criteria: { name: "Mewtwo", edition: "unlimited" }, year: 1999 };
    }, catalog: async query => {
        assert.equal(query.name, "Mewtwo"); assert.equal(query.year, 1999);
        return { status: "matched", candidates: [{ ...card, catalogId: "base1-10", name: "Mewtwo", number: "10/102" }], truncated: false };
    } });
    const result = await prepare({ input, overrides: { minPrice: "10.00", maxPrice: "75.50" } });
    assert.equal(result.criteria.name, "Mewtwo");
    assert.equal(result.criteria.year, 1999);
    assert.equal(result.criteria.edition, "unlimited");
    assert.equal(result.criteria.set, "Base Set");
    assert.equal(result.criteria.number, "10/102");
    assert.equal(result.criteria.finish, "holo");
    assert.equal(result.criteria.minPrice, 10);
    assert.equal(result.criteria.maxPrice, 75.5);
});

test("invalid price overrides stop before AI and blank bounds remain unbounded", async () => {
    let calls = 0;
    const prepare = createSearchPlanner({ interpret: async () => { calls++; return interpreted; },
        catalog: async () => ({ status: "skipped", candidates: [], truncated: false }) });
    for (const overrides of [{ minPrice: 11, maxPrice: 10 }, { minPrice: -1 }, { maxPrice: "1.001" }])
        await assert.rejects(prepare({ input: interpreted.input, overrides }), SearchInputError);
    assert.equal(calls, 0);
    const result = await prepare({ input: interpreted.input, overrides: { minPrice: "", maxPrice: null } });
    assert.equal(result.criteria.minPrice, null);
    assert.equal(result.criteria.maxPrice, null);
});
