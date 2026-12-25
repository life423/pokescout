import assert from "node:assert/strict";
import test from "node:test";
import { createSearchPlanner } from "../../server/search/plan.ts";
import { SearchInputError } from "../../server/search/card-search.ts";
import { StorageUnavailableError } from "../../server/storage/config.ts";
import type { SearchInterpretation } from "../../shared/search-interpretation.ts";
import { createSearchInterpreter } from "../../server/search/interpret.ts";

const interpreted: SearchInterpretation = { input: "1999 Charizard holo", criteria: { name: "Charizard", finish: "holo" }, year: 1999, source: "ai", ambiguous: ["set", "number", "edition"], notes: [] };
const card = { catalogId: "base1-4", name: "Charizard", number: "4/102", set: "Base Set", year: 1999, finishes: ["holo" as const], image: "https://assets.tcgdex.net/en/base/base1/4/low.webp", sourceUrl: "https://api.tcgdex.net/v2/en/cards/base1-4" };
test("a stalled stock-photo check cannot time out a resolved Find printing", async () => {
    const cutoff = new AbortController();
    let photoSignal: AbortSignal | undefined;
    const raw = { ...card, set: "Jungle", name: "Scyther", number: "26/64", catalogId: "jungle-26",
        finishes: ["non-holo" as const], fallbackImage: "https://example.invalid/unconfirmed" };
    const prepare = createSearchPlanner({
        interpret: async () => ({ ...interpreted, criteria: { name: raw.name, edition: "unlimited", finish: "non-holo" } }),
        catalog: async () => ({ status: "matched", candidates: [raw], truncated: false }),
        photoEditions: async (_choices, signal) => {
            photoSignal = signal;
            cutoff.abort();
            // A provider may ignore cancellation while reconciling accepted spend.
            return new Promise<never>(() => {});
        }
    });
    const plan = await prepare({ input: raw.name }, undefined, cutoff.signal);
    assert.equal(plan.requiresReview, false);
    assert.equal(plan.catalogStatus, "matched");
    assert.equal(plan.criteria.edition, "unlimited");
    assert.equal(photoSignal?.aborted, true);
    assert.equal(plan.criteria.number, "26/64");
    assert.equal(plan.choices[0]?.catalogId, raw.catalogId);
    assert.equal(plan.choices[0]?.image, undefined);
    assert.equal(plan.choices[0]?.fallbackImage, undefined);
    assert.ok(raw.image);
});

test("a late catalog match keeps a verified scan and never starts another photo read", async () => {
    const prepare = createSearchPlanner({ interpret: async () => interpreted,
        catalog: async () => ({ status: "matched", candidates: [{ ...card, name: "Machamp", number: "8/102", imageEdition: "unlimited" }], truncated: false }),
        photoEditions: async () => assert.fail("optional photo budget already expired") });
    const plan = await prepare({ input: interpreted.input, overrides: { edition: "unlimited" } }, undefined, AbortSignal.abort());
    assert.equal(plan.choices[0]?.image, card.image);
    assert.equal(plan.choices[0]?.imageEdition, "unlimited");
});

test("the optional photo cutoff never masks a cancelled search or a storage error", async () => {
    for (const cancelled of [true, false]) {
        const controller = new AbortController();
        const prepare = createSearchPlanner({ interpret: async () => interpreted,
            catalog: async () => ({ status: "matched", candidates: [card], truncated: false }),
            photoEditions: async () => {
                if (cancelled) { controller.abort(); return [card]; }
                throw new StorageUnavailableError();
            } });
        await assert.rejects(prepare({ input: interpreted.input, overrides: { edition: "unlimited" } }, controller.signal),
            cancelled ? { name: "AbortError" } : StorageUnavailableError);
    }
});

test("Ampharos Aquapolis reaches its catalog with no inherited Blastoise identity", async () => {
    const prepare = createSearchPlanner({ interpret: createSearchInterpreter({ interpret: async () => ({
        name: "Ampharos", set: "Aquapolis", number: null, year: null, finish: null,
        edition: null, grader: null, grade: null, condition: null, unsupported: [],
    }) }), catalog: async query => {
        assert.equal(query.name, "Ampharos"); assert.equal(query.set, "Aquapolis");
        assert.equal(query.number, undefined); assert.equal(query.year, undefined);
        return { status: "matched", candidates: [{ ...card, catalogId: "ecard2-H1", name: "Ampharos", number: "H1/H32", set: "Aquapolis", year: 2003 }], truncated: false };
    } });
    const result = await prepare({ input: "ampharos aquapolis", overrides: { condition: "any", minPrice: "", maxPrice: "" } });
    assert.equal(result.criteria.name, "Ampharos"); assert.equal(result.criteria.set, "Aquapolis");
    assert.equal(result.criteria.number, "H1/H32"); assert.equal(result.criteria.maxPrice, null);
    assert.equal(result.requiresReview, false);
    assert.equal(result.choices[0]!.name, "Ampharos");
});
test("one catalog-confirmed card continues directly and preserves Any edition", async () => {
    const prepare = createSearchPlanner({ interpret: async () => interpreted, catalog: async query => {
        assert.equal(query.year, 1999); assert.equal(query.name, "Charizard"); return { status: "matched", candidates: [card], truncated: false };
    } });
    const result = await prepare({ input: interpreted.input });
    assert.equal(result.criteria.number, "4/102"); assert.equal(result.criteria.set, "Base Set");
    assert.equal(result.criteria.edition, "any"); assert.equal(result.requiresReview, false);
    assert.equal(result.choices[0]?.image, card.image);
    assert.match(result.notes.join(" "), /Any edition compares/);
});
test("typed slab and edition replace older options, while a later chip edit still wins", async () => {
    const input = "1999 Base Set Charizard PSA 8 Unlimited";
    const prepare = createSearchPlanner({
        interpret: createSearchInterpreter({ interpret: async () => ({
            name: "Charizard", set: "Base Set", number: null, year: 1999, finish: null, edition: "unlimited",
            grader: "PSA", grade: "8", condition: null, unsupported: [],
        }) }),
        catalog: async () => ({ status: "matched", candidates: [card], truncated: false }),
        photoEditions: async choices => choices,
    });
    const defaults = { grader: "CGC", grade: "9", edition: "any", maxPrice: "1400" };
    const result = await prepare({ input, defaults });
    assert.deepEqual(result.criteria, { name: "Charizard", set: "Base Set", number: "4/102", year: 1999,
        finish: "holo", edition: "unlimited", grader: "PSA", grade: "8", condition: "any", minPrice: null, maxPrice: 1400 });
    const changed = await prepare({ input, defaults, overrides: { grade: "7", edition: "any" } });
    assert.equal(changed.criteria.grade, "7");
    assert.equal(changed.criteria.edition, "any");
    assert.equal(changed.criteria.grader, "PSA");
});
test("a typed edition preserves a manually chosen grade when the description omits the grade", async () => {
    const prepare = createSearchPlanner({
        interpret: async () => ({ ...interpreted, criteria: { name: "Charizard", edition: "unlimited", set: "Base Set" } }),
        catalog: async () => ({ status: "matched", candidates: [card], truncated: false }),
        photoEditions: async choices => choices,
    });
    const result = await prepare({ input: "1999 Base Set Charizard Unlimited", defaults: { grader: "PSA", grade: "8", edition: "any" } });
    assert.equal(result.criteria.edition, "unlimited");
    assert.equal(result.criteria.grader, "PSA");
    assert.equal(result.criteria.grade, "8");
});
test("explicit form fields override AI and invalid fields stop before AI", async () => {
    let calls = 0;
    const prepare = createSearchPlanner({ interpret: async () => { calls++; return interpreted; }, catalog: async query => {
        assert.equal(query.number, "4/102"); assert.equal(query.finish, "reverse-holo"); assert.equal(query.edition, "shadowless"); return { status: "not-found", candidates: [], truncated: false };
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
    assert.equal(result.requiresReview, true);
    const failed = createSearchPlanner({ interpret: async () => interpreted, catalog: async () => { throw new StorageUnavailableError(); } });
    await assert.rejects(failed({ input: interpreted.input }), StorageUnavailableError);
});
test("AI-interpreted name-only searches preserve unresolved fields for automatic photo identification", async () => {
    let calls = 0;
    const prepare = createSearchPlanner({ interpret: async () => { calls++; return { ...interpreted, input: "Charizard", criteria: { name: "Charizard" }, year: null, source: "ai" }; },
        catalog: async () => ({ status: "skipped", candidates: [], truncated: false }) });
    const result = await prepare({ input: "Charizard" });
    assert.equal(result.requiresReview, false); assert.equal(result.criteria.name, "Charizard");
    assert.equal(result.criteria.number, ""); assert.equal(result.criteria.set, "");
    assert.equal(result.source, "ai"); assert.equal(calls, 1);
    await prepare({ input: "Charizard", overrides: { number: "4/102", set: "Base Set", finish: "holo" } });
    assert.equal(calls, 2, "A subsequent manually specified search must still go through interpretation.");
});

test("a missing or unavailable catalog does not add a manual confirmation before photo identification", async () => {
    for (const status of ["not-found", "unavailable", "ambiguous"] as const) {
        const prepare = createSearchPlanner({ interpret: async () => interpreted,
            catalog: async () => ({ status, candidates: [], truncated: false }) });
        const result = await prepare({ input: interpreted.input });
        assert.equal(result.requiresReview, false);
        assert.equal(result.criteria.name, "Charizard");
        assert.equal(result.criteria.number, ""); assert.equal(result.criteria.set, "");
        assert.equal(result.criteria.year, 1999);
    }
});

test("1999 mewtwo unlimited preserves inclusive total-price overrides through catalog resolution", async () => {
    const input = "1999 mewtwo unlimited";
    const prepare = createSearchPlanner({ interpret: async value => {
        assert.equal(value, input);
        return { ...interpreted, input, criteria: { name: "Mewtwo", edition: "unlimited" }, year: 1999 };
    }, catalog: async query => {
        assert.equal(query.name, "Mewtwo"); assert.equal(query.year, 1999); assert.equal(query.edition, "unlimited");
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
    assert.equal(result.requiresReview, false);
});

test("one displayed catalog candidate still requires a choice when the result is incomplete", async () => {
    for (const status of ["ambiguous", "not-found", "unavailable", "matched"] as const) {
        const prepare = createSearchPlanner({ interpret: async () => interpreted,
            catalog: async () => ({ status, candidates: [card], truncated: true }) });
        const result = await prepare({ input: interpreted.input });
        assert.equal(result.requiresReview, true);
        assert.equal(result.criteria.number, "");
        assert.equal(result.criteria.set, "");
    }
});

test("multiple finishes require resolution unless Any finish was explicitly chosen", async () => {
    const prepare = createSearchPlanner({ interpret: async () => ({ ...interpreted, criteria: { name: "Charizard" } }),
        catalog: async () => ({ status: "matched", candidates: [{ ...card, finishes: ["holo", "reverse-holo"] }], truncated: false }) });
    const unresolved = await prepare({ input: "Charizard 4/102" });
    assert.equal(unresolved.criteria.finish, "any"); assert.equal(unresolved.requiresReview, true);
    assert.match(unresolved.notes.join(" "), /Choose a finish/);
    const any = await prepare({ input: "Charizard 4/102", overrides: { finish: "any" } });
    assert.equal(any.criteria.finish, "any"); assert.equal(any.requiresReview, false);
    const selected = await prepare({ input: "Charizard 4/102", overrides: { finish: "reverse-holo", edition: "shadowless", minPrice: 10, maxPrice: 50 } });
    assert.equal(selected.criteria.finish, "reverse-holo"); assert.equal(selected.requiresReview, false);
    assert.equal(selected.criteria.edition, "shadowless");
    assert.equal(selected.criteria.minPrice, 10); assert.equal(selected.criteria.maxPrice, 50);
});

test("an explicit Any finish override is not silently narrowed by a single-finish catalog card", async () => {
    const prepare = createSearchPlanner({ interpret: async () => interpreted,
        catalog: async () => ({ status: "matched", candidates: [card], truncated: false }) });
    const result = await prepare({ input: interpreted.input, overrides: { finish: "any" } });
    assert.equal(result.criteria.finish, "any"); assert.equal(result.requiresReview, false);
});

test("one explicitly labelled catalog printing sets edition unless Any edition was selected", async () => {
    const prepare = createSearchPlanner({ interpret: async () => interpreted,
        catalog: async () => ({ status: "matched", candidates: [{ ...card, set: "Base Set (Shadowless)", edition: "shadowless" }], truncated: false }) });
    assert.equal((await prepare({ input: interpreted.input })).criteria.edition, "shadowless");
    assert.equal((await prepare({ input: interpreted.input, overrides: { edition: "any" } })).criteria.edition, "any");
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
test("a graded search never starts without one exact printing: a miss asks for the set and number", async () => {
    for (const status of ["not-found", "unavailable"] as const) {
        const prepare = createSearchPlanner({ interpret: async () => interpreted, catalog: async () => ({ status, candidates: [], truncated: false }) });
        const missed = await prepare({ input: interpreted.input, defaults: { grader: "PSA", grade: "9" } });
        assert.equal(missed.requiresReview, true);
        assert.match(missed.notes.join(" "), /set and card number/);
        const typed = await prepare({ input: interpreted.input, defaults: { grader: "PSA", grade: "9" }, overrides: { set: "Base Set", number: "4/102" } });
        assert.equal(typed.requiresReview, false);
        const raw = await prepare({ input: interpreted.input });
        assert.equal(raw.requiresReview, false);
    }
    const ambiguous = createSearchPlanner({ interpret: async () => interpreted, catalog: async () => ({ status: "ambiguous", candidates: [card, { ...card, catalogId: "base2-4", set: "Base Set 2" }], truncated: false }) });
    assert.equal((await ambiguous({ input: interpreted.input, defaults: { grader: "PSA", grade: "9" } })).requiresReview, true);
});

test("one card filed apart by edition is not a question while any edition is wanted", async () => {
    const plain = { ...card, catalogId: "pkmnprices-1", name: "Pikachu", number: "58/102", finishes: ["non-holo" as const], provider: "PKMNPrices" as const }, shadowless = { ...plain, catalogId: "pkmnprices-2", set: "Base Set (Shadowless)", edition: "shadowless" as const };
    const planned = (extra: { set?: string }, truncated: boolean, edition: "any" | "unlimited", ...candidates: (typeof plain)[]) => createSearchPlanner({ interpret: async () => ({ ...interpreted, criteria: { name: "Pikachu", number: "58/102", edition, ...extra } }),
        catalog: async () => ({ status: "ambiguous", candidates, truncated }), photoEditions: async choices => choices })({ input: "Pikachu 58/102" });
    const plan = (edition: "any" | "unlimited", ...candidates: (typeof plain)[]) => planned({}, false, edition, ...candidates);
    const cut = await planned({ set: "Base Set" }, true, "any", plain, shadowless);
    assert.deepEqual([cut.requiresReview, cut.truncated, cut.choices.length], [false, undefined, 1], "reprints from other sets cut the list short, but the set and number are known");
    assert.equal((await planned({}, true, "any", plain, shadowless)).requiresReview, true, "without a set, the rest of the list could hold another card");
    const any = await plan("any", shadowless, plain);
    assert.deepEqual([any.requiresReview, any.catalogStatus, any.choices.map(choice => choice.catalogId), any.criteria.edition, any.criteria.set], [false, "matched", ["pkmnprices-1"], "any", "Base Set"]);
    assert.equal((await plan("any", plain, { ...plain, catalogId: "pkmnprices-3", set: "Celebrations" })).requiresReview, true, "another set is still a question");
    assert.equal((await plan("any", shadowless, { ...shadowless, catalogId: "pkmnprices-4" })).requiresReview, true);
});

test("a card named without its ex is found by its set and full number", async () => {
    const ex = { ...card, catalogId: "sv03.5-199", name: "Charizard ex", number: "199/165", set: "151", year: 2023 };
    const asked: (boolean | undefined)[] = [];
    const planner = (number: string) => createSearchPlanner({ photoEditions: async choices => choices,
        interpret: async () => ({ ...interpreted, criteria: { name: "Charizard", set: "151", number }, year: null }),
        catalog: async ({ formOptional }) => {
            asked.push(formOptional);
            return formOptional ? { status: "matched", candidates: [ex], truncated: false } : { status: "not-found", candidates: [], truncated: false };
        } });
    const plan = await planner("199/165")({ input: "Charizard 151 199/165" });
    assert.deepEqual([plan.catalogStatus, plan.criteria.name, plan.criteria.finish, plan.requiresReview], ["matched", "Charizard ex", "holo", false]);
    assert.deepEqual(asked, [undefined, true]);
    // Without the total, 199 could be another card.
    assert.equal((await planner("199")({ input: "Charizard 151 199" })).criteria.name, "Charizard");
    assert.equal(asked.length, 3);
});
