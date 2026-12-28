import assert from "node:assert/strict";
import test from "node:test";
import { createSearchPlanner } from "../../server/search/plan.ts";
import { SearchInputError } from "../../server/search/card-search.ts";
import { StorageUnavailableError } from "../../server/storage/config.ts";
import type { SearchInterpretation } from "../../shared/search-interpretation.ts";
import { createSearchInterpreter } from "../../server/search/interpret.ts";
import { intentForPlan, reviewOnRetry, selectionForPlan } from "../../client/src/components/find/artwork-selection.ts";
import { interpretationText } from "../../client/src/components/find/search-workflow.ts";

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

test("numbered (Secret) handoffs retain the exact printing and PSA 10 or explicit raw condition", async () => {
    const name = "Charizard VSTAR", input = name + " (Secret)";
    const printing = { set: "SWSH09: Brilliant Stars", number: "174/172", finish: "holo" };
    const prepare = createSearchPlanner({
        interpret: createSearchInterpreter({ interpret: async text => ({
            name, set: null, number: null, year: null, finish: null, edition: null, grader: null, grade: null,
            condition: null, unsupported: text.includes("Secret") ? ["Secret"] : [],
        }) }),
        catalog: async query => {
            assert.equal(query.name, name);
            assert.equal(query.set, printing.set);
            assert.equal(query.number, printing.number);
            return { status: "matched", truncated: false, candidates: [{ ...card, name: input, set: printing.set,
                number: printing.number, year: 2022, catalogId: "swsh9-174", image: undefined }] };
        },
        photoEditions: async choices => choices,
    });
    for (const fields of [{ ...printing, grader: "PSA", grade: "10" }, { ...printing, grader: "raw", condition: "lightly-played" }]) {
        for (const request of [{ input, overrides: fields }, { input, defaults: fields }]) {
            const result = await prepare(request);
            assert.equal(result.input, name);
            assert.equal(result.criteria.name, name);
            for (const [key, value] of Object.entries(fields)) assert.equal(Reflect.get(result.criteria, key), value);
            assert.equal(result.requiresReview, false);
            assert.equal(result.choices[0]?.name, input);
            assert.equal(result.choices[0]?.catalogId, "swsh9-174");
            assert.equal(result.artworkInput, input);
            assert.equal(result.requiresArtworkConfirmation, undefined);
        }
    }
});

test("exact Secret retries keep the request when the catalog changes or loses the printing", async () => {
    const name = "Charizard VSTAR", input = name + " (Secret)";
    const printing = { set: "SWSH09: Brilliant Stars", number: "174/172", finish: "holo", edition: "any" };
    const exact = { ...card, name: input, set: printing.set, number: printing.number, year: 2022,
        catalogId: "swsh9-174", image: undefined };
    for (const defaults of [{ ...printing, grader: "PSA", grade: "10" },
        { ...printing, grader: "raw", condition: "lightly-played" }]) {
        let candidates = [exact];
        const prepare = createSearchPlanner({
            interpret: createSearchInterpreter({ interpret: async text => {
                assert.equal(text, name);
                return { name, set: null, number: null, year: null, finish: null, edition: null,
                    grader: null, grade: null, condition: null, unsupported: [] };
            } }),
            catalog: async () => ({ status: candidates.length ? "matched" : "not-found", candidates, truncated: false }),
            photoEditions: async choices => choices,
        });
        let previous = await prepare({ input, defaults });
        assert.equal(previous.requiresReview, false);
        assert.equal(previous.input, name);
        for (const match of [exact, { ...exact, name }, { ...exact, name: name + " (Alternate Art Secret)" }, { ...exact, name }]) {
            candidates = [match];
            const request = interpretationText(intentForPlan(previous), previous.criteria.name);
            assert.equal(request, input);
            const next = reviewOnRetry(previous, request, await prepare({ input: request, defaults }));
            assert.equal(next.artworkInput, input);
            assert.equal(next.requiresReview, match !== exact);
            assert.equal(!!next.requiresArtworkConfirmation, match !== exact);
            for (const [key, value] of Object.entries(defaults)) assert.equal(Reflect.get(next.criteria, key), value);
            const displayed = selectionForPlan(next, printing, exact.catalogId, null, true);
            if (match !== exact) assert.deepEqual(displayed, { card: undefined, keptPick: false });
            previous = next;
        }
        candidates = [];
        await assert.rejects(prepare({ input: intentForPlan(previous).input, defaults }), /artwork/);
    }
});

test("the interpreter receives Alternate Art Secret with partial numbers, including an unsupported reading", async () => {
    const name = "Umbreon VMAX", input = name + " (Alternate Art Secret)";
    const ordinary = { ...card, name, set: "Synthetic A", number: "215/230", catalogId: "ordinary", image: undefined };
    const alternate = { ...ordinary, name: input, set: "Synthetic B", number: "215/203", catalogId: "art" };
    for (const candidates of [[ordinary, alternate], [ordinary], []]) {
        const seen: string[] = [];
        const prepare = createSearchPlanner({
            interpret: createSearchInterpreter({ interpret: async text => {
                seen.push(text);
                return { name, set: null, number: null, year: null, finish: null, edition: null, grader: null,
                    grade: null, condition: null, unsupported: candidates.length ? [] : ["Secret"] };
            } }),
            catalog: async () => {
                assert.ok(candidates.length, "an unsupported reading must stop before catalog lookup");
                return { status: candidates.length === 1 ? "matched" : "ambiguous", candidates, truncated: false };
            },
            photoEditions: async choices => choices,
        });
        const pending = prepare({ input, defaults: { number: "215", set: alternate.set },
            overrides: { set: "", grader: "PSA", grade: "10", finish: "holo" } });
        if (!candidates.length) {
            await assert.rejects(pending, /can't search by "Secret"/);
            assert.deepEqual(seen, [input]);
            continue;
        }
        const result = await pending;
        assert.deepEqual(seen, [input]);
        assert.equal(result.input, input);
        assert.equal(result.criteria.name, name);
        assert.equal(result.criteria.set, "");
        assert.equal(result.setFilled, undefined);
        assert.equal(result.requiresReview, true);
        assert.deepEqual(result.choices.map(c => [c.catalogId, c.name, c.number]), candidates.map(c => [c.catalogId, c.name, c.number]));
        const { number, grader, grade, finish } = result.criteria;
        assert.deepEqual({ number, grader, grade, finish }, { number: "215", grader: "PSA", grade: "10", finish: "holo" });
    }
});

test("a full fraction cannot substitute for catalog artwork evidence", async () => {
    const name = "Umbreon VMAX", input = name + " (Alternate Art Secret)";
    const art = { ...card, name: input, set: "Synthetic B", number: "215/203", catalogId: "art", image: undefined };
    const ordinary = { ...art, name, catalogId: "ordinary" };
    const overrides = { set: art.set, number: art.number, finish: "holo", grader: "PSA", grade: "10" };
    for (const candidates of [[ordinary], [art], [ordinary, art], [{ ...art, number: "215/230" }],
        [{ ...art, set: "Synthetic A" }], [{ ...art, finishes: ["reverse-holo" as const] }],
        [{ ...art, name: name + " (Secret)" }], []]) {
        const seen: string[] = [];
        const prepare = createSearchPlanner({
            interpret: createSearchInterpreter({ interpret: async text => {
                seen.push(text);
                return { name, set: null, number: null, year: null, finish: null, edition: null,
                    grader: null, grade: null, condition: null, unsupported: [] };
            } }),
            catalog: async () => ({ status: !candidates.length ? "not-found" : candidates.length === 1 ? "matched" : "ambiguous",
                candidates, truncated: false }),
            photoEditions: async choices => choices,
        });
        const pending = prepare({ input, overrides });
        if (!candidates.length) {
            await assert.rejects(pending, /artwork/);
            assert.deepEqual(seen, [input]);
            continue;
        }
        const result = await pending;
        assert.deepEqual(seen, [input]);
        assert.equal(result.input, input);
        assert.equal(result.criteria.name, name);
        for (const [key, value] of Object.entries(overrides)) assert.equal(Reflect.get(result.criteria, key), value);
        assert.equal(result.requiresReview, candidates.length !== 1 || candidates[0] !== art);
        assert.equal(!!result.requiresArtworkConfirmation, result.requiresReview);
        assert.deepEqual(result.choices.map(c => c.catalogId), candidates.map(c => c.catalogId));
    }
});

test("a typed printing conflicting with defaults or overrides never auto-confirms a (Secret) match", async () => {
    const name = "Charizard VSTAR", fields = { set: "Brilliant Stars", number: "174/172", finish: "holo", grader: "raw", condition: "lightly-played" };
    for (const typed of [{ set: "Lost Origin", number: fields.number }, { set: fields.set, number: "175/172" }]) {
        const input = `${name} ${typed.set} ${typed.number} (Secret)`;
        for (const key of ["defaults", "overrides"] as const) {
            const expected = key === "defaults" ? { ...fields, ...typed } : fields;
            const prepare = createSearchPlanner({
                interpret: createSearchInterpreter({ interpret: async () => ({
                    name, ...typed, year: null, finish: null, edition: null, grader: null, grade: null, condition: null, unsupported: [],
                }) }),
                catalog: async query => {
                    assert.equal(query.set, expected.set);
                    assert.equal(query.number, expected.number);
                    return { status: "matched", truncated: false, candidates: [{ ...card, name: name + " (Secret)",
                        set: expected.set, number: expected.number, catalogId: "synthetic", image: undefined }] };
                },
                photoEditions: async choices => choices,
            });
            const result = await prepare({ input, [key]: fields });
            assert.equal(result.requiresReview, true, key + " " + input);
            assert.equal(result.requiresArtworkConfirmation, true);
            assert.equal(result.input, input);
            for (const [field, value] of Object.entries(expected)) assert.equal(Reflect.get(result.criteria, field), value);
        }
    }
});

test("Find preserves bare Secret, unknown labels, finish instructions and unnumbered requests", async () => {
    const seen: string[] = [];
    const prepare = createSearchPlanner({
        interpret: async text => { seen.push(text); return { ...interpreted, input: text }; },
        catalog: async () => ({ status: "not-found", candidates: [], truncated: false }),
    });
    const names = ["Dark Raichu Secret", "Charizard (Prerelease)", "Charizard (Reverse Holo)", "Secret Wonders"];
    const input = "Charizard VSTAR (Secret)", set = "SWSH09: Brilliant Stars";
    for (const name of names) await prepare({ input: name, overrides: { set, number: "174/172" } });
    await assert.rejects(prepare({ input, defaults: { set, number: "174/172" }, overrides: { number: "" } }), /printed collector number/);
    const variants = ["Charizard (Full Art Secret Rare)", "Charizard (Secret Shining)", "Charizard (Secret Rare)"];
    for (const name of variants) {
        await assert.rejects(prepare({ input: name, overrides: { set, number: "174/172" } }), /artwork/);
    }
    for (const overrides of [{ number: "174/172" }, { set, number: "174" }]) {
        await assert.rejects(prepare({ input, overrides }), /printed collector number/);
    }
    assert.deepEqual(seen, [...names, input, ...variants, input, input]);
});

test("a literal (Secret) inside a typed title survives interpretation and changing retry results", async () => {
    const name = "Charizard VSTAR", set = "Brilliant Stars", number = "174/172";
    const exact = { ...card, name: name + " (Secret)", set, number, year: 2022, catalogId: "swsh9-174", image: undefined };
    const ordinary = { ...exact, name };
    for (const input of [`${name} (Secret) ${set} ${number} PSA 10`, `(secret) ${name} ${set} ${number} PSA 10`]) {
        let candidates = [exact];
        let readings = 0;
        const prepare = createSearchPlanner({
            interpret: createSearchInterpreter({ interpret: async text => {
                readings++;
                return { name, set: text.includes(set) ? set : null, number: text.includes(number) ? number : null,
                    grader: text.includes("PSA") ? "PSA" : null, grade: text.includes("PSA") ? "10" : null,
                    year: null, finish: null, edition: null, condition: null, unsupported: /secret/i.test(text) ? ["Secret"] : [] };
            } }),
            catalog: async () => ({ status: candidates.length ? "matched" : "not-found", candidates, truncated: false }),
            photoEditions: async choices => choices,
        });
        let prior = await prepare({ input });
        assert.equal(readings, 1);
        assert.equal(prior.requiresReview, false);
        assert.equal(prior.artworkInput, input);
        for (const candidate of [ordinary, ordinary, { ...exact, name: name + " (Alternate Art Secret)" }]) {
            candidates = [candidate];
            const request = interpretationText(intentForPlan(prior), prior.criteria.name);
            assert.equal(request, input);
            const result = await prepare({ input: request });
            assert.equal(result.requiresArtworkConfirmation, true);
            assert.equal(result.requiresReview, true);
            assert.equal(result.artworkInput, input);
            assert.equal(result.criteria.set, set);
            assert.equal(result.criteria.number, number);
            assert.equal(result.criteria.grader, "PSA");
            assert.equal(result.criteria.grade, "10");
            assert.equal(selectionForPlan(result, { set, number, finish: "holo", edition: "any" },
                exact.catalogId, null, true).card, undefined);
            prior = result;
        }
        candidates = [];
        await assert.rejects(prepare({ input: intentForPlan(prior).input }), /artwork/);
        assert.equal(readings, 5);
    }
});

test("embedded Secret repair keeps other instructions and never retries or suppresses an unsupported term", async () => {
    const name = "Charizard VSTAR", defaults = { set: "Brilliant Stars", number: "174/172", finish: "holo" };
    const seen: string[] = [];
    const prepare = createSearchPlanner({
        interpret: createSearchInterpreter({ interpret: async text => {
            seen.push(text);
            return { name, set: null, number: null, grader: null, grade: null, year: null, finish: null,
                edition: null, condition: null, unsupported: text.includes("Secret") ? ["Secret"] : text.includes("autographed") ? ["autographed"] : [] };
        } }),
        catalog: async () => ({ status: "matched", truncated: false, candidates: [
            { ...card, name: name + " (Secret)", set: defaults.set, number: defaults.number, image: undefined },
        ] }),
        photoEditions: async choices => choices,
    });
    const input = name + " (Secret) alternate art";
    const result = await prepare({ input, defaults: { ...defaults, condition: "lightly-played" } });
    assert.equal(result.artworkInput, input);
    assert.equal(result.requiresArtworkConfirmation, true);
    assert.equal(result.criteria.condition, "lightly-played");
    assert.equal(result.criteria.finish, "holo");
    await assert.rejects(prepare({ input: name + " (Secret) autographed", defaults }), /autographed|supports one English card/i);
    await assert.rejects(prepare({ input: name + " (Secret) alternate art", defaults: { number: "174" } }), /can't search by "Secret"/);
    assert.deepEqual(seen, [name + " alternate art", name + " autographed", input]);
});

test("embedded (Secret) requires complete printing evidence even for a matching catalog label", async () => {
    const name = "Charizard VSTAR", set = "Brilliant Stars";
    for (const details of [{ number: "174" }, { number: "174/172" }, {}, { set, number: "174" }]) {
        const input = `${name} (Secret) lightly played`;
        const prepare = createSearchPlanner({
            interpret: async text => {
                assert.equal(text, input);
                return { ...interpreted, input: name, criteria: { name, condition: "lightly-played" } };
            },
            catalog: async () => ({ status: "matched", truncated: false,
                candidates: [{ ...card, name: name + " (Secret)", set, number: "174/172", image: undefined }] }),
            photoEditions: async choices => choices,
        });
        const result = await prepare({ input, defaults: details });
        assert.equal(result.artworkInput, input);
        assert.equal(result.requiresArtworkConfirmation, true);
        assert.equal(result.criteria.condition, "lightly-played");
    }
});

test("free-text collector numbers retain artwork review through the interpreter and retries", async () => {
    const name = "Umbreon VMAX", label = "(Alternate Art Secret)", set = "Evolving Skies";
    const ordinary = { ...card, name, set, number: "215/203", year: 2021, catalogId: "ordinary", image: undefined };
    const art = { ...ordinary, name: name + " " + label, catalogId: "art" };
    for (const [input, number, candidate] of [
        [`${name} ${set} 215/203 ${label}`, "215/203", ordinary],
        [`${name} ${label} ${set} 215/203`, "215/203", ordinary],
        [`${name} #215 ${label}`, "215", ordinary],
        [`${name} 215/203 ${label}`, "215/203", art],
        [`${name} ${set} 215/203 ${label}`, "215/203", art],
        [`${name} ${label} 215/203`, "215/203", null],
    ] as const) {
        const prepare = createSearchPlanner({
            interpret: createSearchInterpreter({ interpret: async text => {
                assert.ok(text.includes(label), text);
                return { name, set: text.includes(set) ? set : null, number: text.includes(number) ? number : null,
                    year: null, finish: null, edition: null, grader: null, grade: null, condition: null, unsupported: [] };
            } }),
            catalog: async query => {
                assert.equal(query.number, number);
                return { status: candidate ? "matched" : "not-found", candidates: candidate ? [candidate] : [], truncated: false };
            },
            photoEditions: async choices => choices,
        });
        const overrides = { grader: "PSA", grade: "10", finish: "holo" };
        if (!candidate) { await assert.rejects(prepare({ input, overrides }), /artwork/); continue; }
        const first = await prepare({ input, overrides });
        const retry = await prepare({ input: first.input, overrides, defaults: { set: first.criteria.set, number: first.criteria.number } });
        for (const plan of [first, retry]) {
            const review = candidate !== art || !input.includes(set);
            assert.equal(plan.requiresReview, review, input);
            assert.equal(!!plan.requiresArtworkConfirmation, review, input);
            if (review) assert.equal(plan.input, input);
            assert.equal(plan.criteria.number, number);
            assert.equal(plan.criteria.grade, "10");
            assert.equal(plan.criteria.grader, "PSA");
            assert.equal(plan.criteria.finish, "holo");
            assert.equal(plan.choices[0]?.catalogId, candidate.catalogId);
        }
    }
});

test("artwork evidence respects the effective finish and edition after explicit overrides", async () => {
    const input = "Charizard (Alternate Art Secret)";
    const prepare = createSearchPlanner({
        interpret: async () => ({ ...interpreted, input, criteria: { name: card.name, finish: "reverse-holo", edition: "unlimited" } }),
        catalog: async () => ({ status: "matched", truncated: false, candidates: [
            { ...card, name: input, edition: "first-edition", image: undefined },
        ] }),
        photoEditions: async choices => choices,
    });
    const defaults = { set: card.set, number: card.number, finish: "holo", edition: "first-edition" };
    const typed = await prepare({ input, defaults });
    assert.equal(typed.requiresArtworkConfirmation, true);
    assert.equal(typed.criteria.finish, "reverse-holo");
    assert.equal(typed.criteria.edition, "unlimited");
    const edited = await prepare({ input, defaults, overrides: { finish: "holo", edition: "first-edition" } });
    assert.equal(edited.requiresReview, false);
    assert.equal(edited.criteria.finish, "holo");
    assert.equal(edited.criteria.edition, "first-edition");
});

test("an exact Full Art scan can proceed, while extra artwork words survive a bare Secret suffix", async () => {
    const defaults = { set: card.set, number: card.number, finish: "holo", condition: "near-mint" };
    for (const [input, match, review] of [
        ["Charizard (Full Art)", "Charizard (Full Art)", false],
        ["Charizard (Full Art)", "Charizard", true],
        ["Charizard alternate art (Secret)", "Charizard (Secret)", true],
        ["Charizard (Secret Shining) 4/102", "Charizard", true],
    ] as const) {
        const prepare = createSearchPlanner({
            interpret: async text => ({ ...interpreted, input: text }),
            catalog: async () => ({ status: "matched", truncated: false, candidates: [{ ...card, name: match, image: undefined }] }),
            photoEditions: async choices => choices,
        });
        const result = await prepare({ input, defaults });
        assert.equal(result.requiresReview, review, input);
        assert.equal(!!result.requiresArtworkConfirmation, review, input);
        assert.equal(result.criteria.condition, "near-mint");
        if (review) assert.equal(result.input, input);
    }
});
