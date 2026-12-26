import assert from "node:assert/strict";
import test from "node:test";
import { conditionWorth, pricedCondition } from "../../server/search/condition-worth.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";

const assessed = (condition: string) => ({ conditionAssessment: { condition } }) as Parameters<typeof pricedCondition>[0];

test("a copy is priced at our condition, or at its seller's own when that is worse", () => {
    const priced = (condition: string, words: string, field = "") => pricedCondition(assessed(condition), `Pichu 12/111 ${words}`, field);
    assert.equal(priced("near-mint", ""), "NM");
    assert.equal(priced("near-mint", "MP", "Near mint or better"), "MP");
    assert.equal(priced("moderately-played", "NM"), "MP", "good words never raise it");
    assert.equal(priced("near-mint", "NM/LP"), "NM");
    assert.equal(pricedCondition({ conditionAssessment: null } as Parameters<typeof pricedCondition>[0], "Pichu", ""), null);
});

test("only conditions that have sold often enough get a price", async () => {
    const criteria = parseCardSearch({ name: "Pichu", number: "12/111", set: "Neo Genesis", grader: "raw", edition: "unlimited", finish: "holo" }), asked: unknown[] = [];
    const price = (price: number, salesUsed: number) => ({ price, salesUsed });
    const deps = { catalog: async () => ({ status: "matched", truncated: false, candidates: [{ provider: "PKMNPrices", catalogId: "pkmnprices-7", name: "Pichu", number: "12/111", set: "Neo Genesis", year: 2000, finishes: ["holo"], sourceUrl: "" }] }),
        value: async (request: unknown) => { asked.push(request); return { everyCondition: { NM: price(50, 9), LP: price(35.5, 3), MP: price(34, 2), HP: price(20, 0) } }; } } as unknown as Parameters<typeof conditionWorth>[3];
    const worth = await conditionWorth(criteria, criteria, undefined, deps);
    assert.deepEqual(worth, { edition: "unlimited", finish: "holo", cents: { NM: 5000, LP: 3550 } });
    assert.equal(asked.length, 1);
    assert.equal(await conditionWorth({ ...criteria, finish: "any" }, criteria, undefined, deps), null, "an open finish has no single price");
});
