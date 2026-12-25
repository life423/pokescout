import assert from "node:assert/strict";
import test from "node:test";
import type { CatalogChoice } from "../../shared/search-plan.ts";
import type { PrintingAssessment } from "../../shared/listing-review.ts";
import type { CatalogResolution, CatalogQuery } from "../../server/search/catalog/catalog.ts";
import { normalizeObservedEdition, resolveObservedIdentity } from "../../server/search/catalog/observed-catalog.ts";
import { originalPrinting } from "./printing-fixture.ts";

const card = (changes: Partial<CatalogChoice> = {}): CatalogChoice => ({ catalogId: "pkmnprices-1", name: "Shining Magikarp", number: "66/64",
    set: "Neo Revelation", year: null, finishes: ["holo"], provider: "PKMNPrices", sourceUrl: "https://api.pkmnprices.com/v1/cards/1", ...changes });
const result = (candidates: CatalogChoice[], truncated = false): CatalogResolution => ({ status: candidates.length === 1 && !truncated ? "matched" : "ambiguous", candidates, truncated });
const observed = { name: "Shining Magikarp", number: "66/64", finish: "holo", language: "English" } as const;
const celebrations = (): PrintingAssessment => ({ release: "celebrations", edition: null, confidence: "high", observations: [
    { feature: "anniversary-mark", value: "present", photoIndices: [1], evidence: "A clear Pikachu 25th logo is printed on the card." },
    { feature: "front-layout", value: "present", photoIndices: [1], evidence: "The complete front is visible." },
] });

test("an abbreviated photographed set queries its precise EX expansion and still checks returned sets", async () => {
    const copy = { ...observed, name: "Rayquaza ex", number: "97/97", set: "Pokémon Dragon" };
    const response = (set: string) => resolveObservedIdentity(copy, { catalog: async query => {
        assert.equal(query.set, "EX Dragon");
        return result([card({ name: copy.name, number: copy.number, set })]);
    } });
    assert.equal((await response("EX Dragon")).status, "matched");
    for (const set of ["EX Dragon Frontiers", "EX Sandstorm", "Dragon (Promo)", "EX Dragon (World Championships)"])
        assert.equal((await response(set)).status, "not-found", set);
});

test("observed edition prose cannot become invalid search criteria or invented Unlimited evidence", async () => {
    for (const [value, expected] of [["First Edition", "first-edition"], ["1st-edition", "first-edition"],
        [" unlimited edition ", "unlimited"], ["shadowless", "shadowless"]]) assert.equal(normalizeObservedEdition(value), expected);
    for (const value of [undefined, null, "none", "unknown", "not applicable", "any", "no first edition stamp", "not unlimited", "standard", "special edition"])
        assert.equal(normalizeObservedEdition(value), undefined);
    const queries: CatalogQuery[] = [];
    const found = await resolveObservedIdentity({ ...observed, edition: "not applicable" as any }, { catalog: async query => {
        queries.push(query); return result([card()]);
    } });
    assert.equal(found.status, "matched");
    assert.equal(Object.hasOwn(queries[0]!, "edition"), false);
});

test("photo name and full number resolve independently of a wrong seller set", async () => {
    const queries: CatalogQuery[] = [];
    const found = await resolveObservedIdentity({ ...observed, sellerSet: "Base Set" }, { catalog: async query => {
        queries.push(query); return result([card()]);
    } });
    assert.deepEqual(queries, [{ name: "Shining Magikarp", number: "66/64", finish: "holo" }]);
    assert.equal(found.status, "matched"); assert.equal(found.candidates[0]?.set, "Neo Revelation");
});

test("different catalog printings remain ambiguous until photos establish a release", async () => {
    const choices = [card(), card({ catalogId: "pkmnprices-2", set: "Celebrations: Classic Collection" })];
    // A known reprint needs its specific visible printing evidence. It cannot
    // be selected from the shared name and fraction alone.
    const found = await resolveObservedIdentity(observed, { catalog: async () => result(choices) });
    assert.equal(found.status, "ambiguous");
    assert.equal(found.candidates.length, 2);
});

test("visible Celebrations evidence selects its release despite an original seller label", async () => {
    const found = await resolveObservedIdentity({ ...observed, sellerSet: "Neo Revelation", printingAssessment: celebrations() }, { catalog: async query => {
        assert.equal(query.set, "Celebrations");
        return result([card(), card({ catalogId: "pkmnprices-2", set: "Celebrations: Classic Collection" })]);
    } });
    assert.equal(found.status, "matched"); assert.equal(found.candidates[0]?.set, "Celebrations: Classic Collection");
});

test("a photo-established subset can retain its visible fraction when the catalog uses a local ID", async () => {
    const calls: string[] = [];
    const found = await resolveObservedIdentity({ ...observed, printingAssessment: celebrations() }, { catalog: async query => {
        calls.push(query.number!);
        return query.number === "66/64" ? { status: "not-found", candidates: [], truncated: false }
            : result([card({ number: "66", set: "Celebrations: Classic Collection" })]);
    } });
    assert.deepEqual(calls, ["66/64", "66"]);
    assert.equal(found.status, "matched"); assert.equal(found.candidates[0]?.number, "66/64");
});

test("Base Set lookalikes require actual release evidence even with a single catalog result", async () => {
    const base = card({ name: "Blastoise", number: "2/102", set: "Base Set" });
    const input = { name: "Blastoise", number: "2/102", finish: "holo" } as const;
    assert.equal((await resolveObservedIdentity(input, { catalog: async () => result([base]) })).status, "ambiguous");
    const found = await resolveObservedIdentity({ ...input, printingAssessment: originalPrinting() }, { catalog: async query => {
        assert.equal(query.edition, "unlimited"); return result([base]);
    } });
    assert.equal(found.status, "matched");
});

test("insufficient local IDs, foreign cards and contradictory visual sets cause no catalog requests", async () => {
    let calls = 0;
    const options = { catalog: async () => { calls++; return result([card()]); } };
    assert.equal((await resolveObservedIdentity({ ...observed, number: "66", sellerSet: "Neo Revelation" }, options)).status, "ambiguous");
    assert.equal((await resolveObservedIdentity({ ...observed, language: "Japanese" }, options)).status, "not-found");
    assert.equal((await resolveObservedIdentity({ ...observed, set: "Neo Revelation", printingAssessment: celebrations() }, options)).status, "not-found");
    assert.equal(calls, 0);
});

test("wrong forms, numbers, finishes and unresolved page coverage cannot manufacture a unique identity", async () => {
    const partial = await resolveObservedIdentity(observed, { catalog: async () => result([card()], true) });
    assert.equal(partial.status, "ambiguous"); assert.equal(partial.truncated, true);
    for (const change of [{ name: "Magikarp" }, { number: "66/130" }, { finishes: ["non-holo" as const] }]) {
        assert.equal((await resolveObservedIdentity(observed, { catalog: async () => result([card(change)]) })).status, "not-found");
    }
});

test("cancellation and catalog failures never select seller claims as a fallback", async () => {
    const controller = new AbortController(); controller.abort();
    await assert.rejects(resolveObservedIdentity(observed, { signal: controller.signal, catalog: async () => { throw Error("must not call"); } }), { name: "AbortError" });
    assert.equal((await resolveObservedIdentity({ ...observed, sellerSet: "Neo Revelation" }, { catalog: async () => ({ status: "unavailable", candidates: [], truncated: false }) })).status, "unavailable");
});
