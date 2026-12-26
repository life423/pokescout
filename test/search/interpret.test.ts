import assert from "node:assert/strict";
import test from "node:test";
import { createSearchInterpreter, validateInterpretation, SearchInterpretationError } from "../../server/search/interpret.ts";
import { createSearchPlanner } from "../../server/search/plan.ts";
import { SearchInputError } from "../../server/search/card-search.ts";
import { findCardForValue } from "../../server/value/service.ts";
import { getAiUsageContext, withAiUsageContext, getAiDispatchSignal, withAiDispatchSignal, withAcceptedAiResponse } from "../../server/ai/usage-context.ts";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createAiSpendingGuard, estimateRequestUsd, reserveRawRequestUsd, reportedUsd, SearchCostLimitError } from "../../server/ai/spending.ts";

const reading = (changes: Record<string, unknown> = {}) => ({ name: "Charizard", set: null, number: null, year: null,
    finish: null, edition: null, grader: null, grade: null, condition: null, unsupported: [], ...changes });

test("explicit photo condition filters stay distinct from slab grades and each other", () => {
    for (const [words, condition] of [["mint", "mint"], ["near mint", "near-mint"],
        ["mint or near mint", "mint-or-near-mint"], ["exclude damaged", "exclude-damaged"],
        ["moderately played", "moderately-played"], ["MP", "moderately-played"],
        ["heavily played", "heavily-played"], ["highly played", "heavily-played"], ["HP", "heavily-played"],
        ["damaged", "damaged"], ["DMG", "damaged"]]) {
        assert.equal(validateInterpretation(reading({ condition }), "Charizard " + words).criteria.condition, condition);
    }
    assert.equal(validateInterpretation(reading({ condition: "mint" }), "Charizard near mint").criteria.condition, "near-mint");
    assert.throws(() => validateInterpretation(reading({ condition: "mint" }), "Charizard not near mint"), /condition/);
    assert.equal(validateInterpretation(reading(), "Charizard 120 HP").criteria.condition, undefined);
    assert.equal(validateInterpretation(reading({ number: "4/102", condition: "heavily-played" }), "Charizard 4/102 HP").criteria.condition, "heavily-played");
    assert.throws(() => validateInterpretation(reading({ condition: "damaged" }), "Charizard no damaged"), /condition/);
});

test("replay English Ampharos with any edition from the live PSA 7 search", () => {
    const input = "English Ampharos Neo Genesis 1/111 holo PSA 7 any edition";
    const saved = reading({ name: "Ampharos", set: "Neo Genesis", number: "1/111", finish: "holo",
        grader: "PSA", grade: "7", unsupported: ["English", "any edition"] });
    assert.deepEqual(validateInterpretation(saved, input).criteria, {
        name: "Ampharos", set: "Neo Genesis", number: "1/111", finish: "holo", grader: "PSA", grade: "7", edition: "any",
    });
    assert.throws(() => validateInterpretation({ ...saved, unsupported: [...saved.unsupported, "signed"] }, input + " signed"),
        /supports one English card/);
});

test("single-token printed names always use AI interpretation", async () => {
    for (const input of ["charizard", "Ampharos", "Ho-Oh", "Farfetch'd"]) {
        let calls = 0;
        const plan = createSearchInterpreter({ interpret: async text => {
            calls++; assert.equal(text, input); return reading({ name: input });
        } });
        const result = await plan(input);
        assert.equal(calls, 1); assert.equal(result.source, "ai");
        assert.equal(result.criteria.name, input);
        assert.equal(result.year, null);
        assert.deepEqual(result.ambiguous, ["set", "number", "edition", "finish"]);
    }
});
test("numbered full-art requests keep their exact identity and other constraints", async () => {
    const card = { name: "Reshiram", number: "113/114", set: "Black & White", finish: "holo" };
    const interpret = createSearchInterpreter({ interpret: async () => reading({ ...card, unsupported: ["full art"] }) });
    const text = "Reshiram 113/114 Black & White, holo full art";
    assert.deepEqual((await interpret(text)).criteria, card);
    for (const extra of ["Japanese", "signed"]) await assert.rejects(interpret(text + " " + extra), /supports one English card/);
    const choose = createSearchPlanner({ interpret: createSearchInterpreter({ interpret: async () => reading({ name: "Reshiram", unsupported: ["full art"] }) }),
        catalog: async () => ({ status: "matched", truncated: false, candidates: [{ catalogId: "bw1-113", name: "Reshiram",
            set: "Black & White", number: "113/114", finishes: ["holo"], year: 2011, sourceUrl: "https://api.tcgdex.net/v2/en/cards/bw1-113" }] }),
        photoEditions: async cards => cards });
    const plan = await choose({ input: "Reshiram full art" });
    assert.equal(plan.requiresReview, true);
    assert.equal(plan.choices[0].number, "113/114");
    assert.throws(() => validateInterpretation(reading({ ...card, number: "112/114", unsupported: ["full art"] }), text), /collector number/);
});
test("words about rarity, artwork or yellow cheeks don't stop a search for a named card", async () => {
    // Both searches on December 26 ended with "This search supports one English card".
    const charizard = { name: "Charizard ex", number: "199/165", set: "Scarlet & Violet 151" }, pikachu = { name: "Pikachu", number: "58/102", set: "Base Set", year: 1999, edition: "unlimited" };
    for (const [text, card, unsupported] of [
        ["Charizard ex 199/165 Scarlet & Violet 151 special illustration rare English ungraded", charizard, ["special illustration rare", "English"]],
        ["Charizard ex 199/165 Scarlet & Violet 151 special illustration rare English ungraded", charizard, ["special illustration rare English"]],
        ["Charizard ex 199/165 Scarlet & Violet 151 SIR ungraded", charizard, ["SIR"]],
        ["1999 Base Set Unlimited Pikachu 58/102 yellow cheeks ungraded", pikachu, ["yellow cheeks"]],
        ["1999 Base Set Unlimited Pikachu 58/102 yellow cheeks ungraded", pikachu, ["Pikachu yellow cheeks"]],
    ] as const) {
        const found = validateInterpretation(reading({ ...card, grader: "raw", unsupported }), text);
        assert.equal(found.criteria.number, card.number, text);
        assert.equal(found.criteria.set, card.set);
    }
    for (const words of ["red cheeks", "signed", "misprint", "lot of 5"])
        assert.throws(() => validateInterpretation(reading({ ...pikachu, unsupported: [words] }), "1999 Base Set Unlimited Pikachu 58/102 " + words),
            words === "signed" ? /supports one English card/ : new RegExp(`Find can't search by "${words}"`));
    assert.throws(() => validateInterpretation(reading({ ...pikachu, unsupported: ["free shipping"] }), "1999 Base Set Unlimited Pikachu 58/102"), /did not preserve/);
    // Without a collector number the artwork is picked from pictures.
    const choose = createSearchPlanner({ interpret: createSearchInterpreter({ interpret: async () => reading({ name: "Charizard ex", unsupported: ["special illustration rare"] }) }),
        catalog: async () => ({ status: "matched", truncated: false, candidates: [{ catalogId: "sv03.5-199", name: "Charizard ex",
            set: "151", number: "199/165", finishes: ["holo"], year: 2023, sourceUrl: "https://api.tcgdex.net/v2/en/cards/sv03.5-199" }] }), photoEditions: async cards => cards });
    assert.equal((await choose({ input: "Charizard ex special illustration rare" })).requiresReview, true);
});
test("compound printed names retain their complete form through interpretation", async () => {
    for (const input of ["Charizard ex", "Dark Charizard", "Blaine's Charizard", "Mr. Mime", "Shining Magikarp", "Alolan Vulpix"]) {
        let calls = 0;
        const plan = createSearchInterpreter({ interpret: async text => {
            calls++; assert.equal(text, input); return reading({ name: input });
        } });
        const result = await plan(input);
        assert.equal(calls, 1); assert.equal(result.source, "ai");
        assert.equal(result.criteria.name, input); assert.equal(result.criteria.set, undefined);
    }
});
test("Find keeps an attached EX or GX through spelling correction and a shortened interpretation", async () => {
    for (const [typed, full, short] of [
        ["Charizard-EX", "Charizard-EX", "Charizard"], ["Charzard-EX", "Charizard-EX", "Charizard"],
        ["M Rayquaza-EX", "M Rayquaza-EX", "M Rayquaza"], ["Umbreon‑GX", "Umbreon‑GX", "Umbreon"],
        ["Gengar & Mimikyu-GX", "Gengar & Mimikyu-GX", "Gengar & Mimikyu"], ["Ho-Oh-GX", "Ho-Oh-GX", "Ho-Oh"],
    ]) {
        const input = typed + " 12/106 holo";
        const partial = reading({ name: short, number: "12/106", finish: "holo" });
        const interpret = createSearchInterpreter({ interpret: async text => {
            assert.equal(text, full + " 12/106 holo");
            return partial;
        } });
        assert.equal((await interpret(input)).criteria.name, full);
        assert.throws(() => validateInterpretation(partial, full + " 12/106 holo"), /omitted part/);
    }
    const partner = createSearchInterpreter({ interpret: async () => reading({ name: "Mimikyu-GX", number: "165/181" }) });
    await assert.rejects(partner("Gengar & Mimikyu-GX 165/181"), /omitted part/);
    for (const [typed, name] of [["Gengar and Mimikyu-GX 165/181", "Mimikyu-GX"], ["Gengar & Mimikyu GX 165/181", "Mimikyu GX"], ["Mewtwo & Mew-GX 71/236", "Mew-GX"],
        ["Arceus & Dialga & Palkia-GX 156/236", "Dialga & Palkia-GX"], ["Arceus and Dialga and Palkia-GX 156/236", "Dialga and Palkia-GX"]] as const)
        await assert.rejects(createSearchInterpreter({ interpret: async () => reading({ name, number: typed.split(" ").at(-1)! }) })(typed), /omitted part/, typed);
    for (const [typed, name, wanted] of [["Gengar and Mimikyu-GX 165/181", "Gengar & Mimikyu", "Gengar & Mimikyu-GX"], ["Arceus & Dialga & Palkia-GX 156/236", "Arceus & Dialga & Palkia-GX", "Arceus & Dialga & Palkia-GX"],
        ["Raichu & Alolan Raichu-GX 54/236", "Raichu & Alolan Raichu-GX", "Raichu & Alolan Raichu-GX"]] as const)
        assert.equal((await createSearchInterpreter({ interpret: async () => reading({ name, number: typed.split(" ").at(-1)! }) })(typed)).criteria.name, wanted, typed);
    const dragon = reading({ name: "Charizard", set: "EX Dragon", number: "100/97" });
    assert.equal((await createSearchInterpreter({ interpret: async () => dragon })("Charizard 100/97 EX Dragon")).criteria.name, "Charizard");
});

test("Ampharos Aquapolis uses interpretation to separate the card from its set", async () => {
    let calls = 0;
    const plan = createSearchInterpreter({ interpret: async text => {
        calls++; assert.equal(text, "ampharos aquapolis");
        return reading({ name: "Ampharos", set: "Aquapolis" });
    } });
    const result = await plan("ampharos aquapolis");
    assert.equal(calls, 1); assert.equal(result.source, "ai");
    assert.deepEqual(result.criteria, { name: "Ampharos", set: "Aquapolis" });
    assert.equal(result.year, null);
    assert.throws(() => validateInterpretation(reading({ name: "Blastoise", set: "Base Set", number: "2/102" }), "ampharos aquapolis"),
        /did not preserve your card request/);
});
test("1999 Charizard holo is interpreted without invented set, number or edition", async () => {
    let calls = 0;
    const plan = createSearchInterpreter({ interpret: async text => { calls++; assert.equal(text, "1999 Charizard holo"); return reading({ year: 1999, finish: "holo" }); } });
    const result = await plan("1999 Charizard holo");
    assert.equal(calls, 1);
    assert.deepEqual(result.criteria, { name: "Charizard", finish: "holo" });
    assert.equal(result.year, 1999);
    assert.deepEqual(result.ambiguous, ["set", "number", "edition"]);
});
test("Find uses the requested year exactly once, independent of the model year", async () => {
    for (const [input, fields, expected] of [
        ["1999 Charizard holo", { finish: "holo" }, 1999],
        ["1999 Charizard holo", { finish: "holo", year: 2000 }, 1999],
        ["１９９９ Charizard holo", { finish: "holo" }, 1999],
        ["Charizard Base Set", { set: "Base Set", year: 1999 }, null],
        ["1999 Charizard Base Set 1999", { set: "Base Set", year: 1999 }, 1999],
        ["Charizard Base Set 4/102 1999 Holo", { set: "Base Set", number: "4/102", finish: "holo" }, 1999],
        ["Charizard Base Set 2 4/130 2000 Holo", { set: "Base Set 2", number: "4/130", finish: "holo", year: 1999 }, 2000],
    ] as const) {
        let calls = 0;
        const answer = Object.freeze(reading(fields));
        const years: (number | undefined)[] = [];
        const plan = createSearchPlanner({
            interpret: createSearchInterpreter({ interpret: async () => { calls++; return answer; } }),
            catalog: async query => { if (!query.formOptional) years.push(query.year); return { status: "not-found", candidates: [], truncated: false }; },
            photoEditions: async choices => choices,
        });
        const result = await plan({ input });
        assert.equal(calls, 1);
        assert.deepEqual(years, [expected ?? undefined], input);
        assert.equal(result.year, expected);
        assert.equal(result.criteria.year, expected ?? 0);
    }
});

test("the repeated-year Base Set request keeps its wording and one catalog year", async () => {
    const input = "1999 base set Charizard 1999";
    const answer = Object.freeze(reading({ year: 1999, set: "base set" }));
    const interpret = createSearchInterpreter({ interpret: async text => { assert.equal(text, input); return answer; } });
    const result = await interpret(input);
    assert.equal(result.input, input);
    assert.equal(result.year, 1999);
    assert.equal(result.criteria.name, "Charizard");
    assert.equal(result.criteria.set, "base set");
    await assert.rejects(createSearchInterpreter({ interpret: async () => ({ ...answer, set: "Jungle" }) })(input), /set/);
});

test("a marked collector number or fraction never supplies a release year", async () => {
    for (const [text, number, year] of [
        ["Pikachu #2016", "2016", null], ["Pikachu # 2016", "2016", null], ["Pikachu No. 2016", "2016", null],
        ["Pikachu number 2016", "2016", null], ["1999 Pikachu #2016", "2016", 1999],
        ["2016 Pikachu #2016", "2016", 2016], ["Pikachu #25 2016", "25", 2016],
        ["Pikachu 12/1999", "12/1999", null], ["Pikachu #1999/2000", "1999/2000", null],
        ["Pikachu 2016 / 25 2021", "2016/25", 2021],
    ] as const) {
        for (const reported of [null, 2016]) {
            const interpret = createSearchInterpreter({ interpret: async () => reading({ name: "Pikachu", number, year: reported }) });
            const result = await interpret(text);
            assert.equal(result.year, year, text);
            assert.equal(result.criteria.number, number);
        }
    }
    const byYear = await createSearchInterpreter({ interpret: async () => reading({ name: "Pikachu" }) })("Pikachu 2016");
    assert.equal(byYear.year, 2016);
    assert.equal(byYear.criteria.number, undefined);
});

test("only a complete and unambiguous marked number can displace a year", async () => {
    const read = (number: string) => createSearchInterpreter({ interpret: async () => reading({ name: "Pikachu", number }) });
    assert.equal((await read("12345")("Pikachu number 12345")).criteria.number, "12345");
    await assert.rejects(read("1234")("Pikachu number 12345"), /collector number/);
    assert.equal((await read("2016")("Pikachu #2016 #2016")).year, null);
    assert.equal((await read("25/25")("Pikachu #25 25/25 2021")).year, 2021);
    for (const input of ["Pikachu #2016 or #2021", "Pikachu 25/25 #25 25/99"])
        await assert.rejects(read("2016")(input), /one card number/i);
});

test("No. in a printed name survives without making explicit numbers optional", async () => {
    const name = "Pikachu No. 1 Trainer";
    const named = createSearchInterpreter({ interpret: async () => reading({ name }) });
    assert.deepEqual((await named(name)).criteria, { name });
    const numbered = createSearchInterpreter({ interpret: async () => reading({ name, number: "25" }) });
    assert.equal((await numbered(name + " #25")).criteria.number, "25");
    const omitted = createSearchInterpreter({ interpret: async () => reading({ name: "Pikachu" }) });
    await assert.rejects(omitted(name), /printed name/);
    await assert.rejects(omitted("Pikachu number 25"), /collector number/);
    await assert.rejects(omitted("Pikachu No. 2016"), /collector number/);
});

test("a named McDonald's Collection is a set, never a reason to strip a card's owner", async () => {
    for (const year of [null, 2021]) {
        const set = "McDonald's Collection 2021";
        const interpret = createSearchInterpreter({ interpret: async () => reading({ name: "Pikachu", set, year }) });
        const result = await interpret("Pikachu McDonald’s Collection 2021");
        assert.equal(result.year, 2021);
        assert.deepEqual(result.criteria, { name: "Pikachu", set });
        await assert.rejects(interpret("Blaine's Pikachu McDonald's Collection 2021"), /printed name/);
        const wrong = createSearchInterpreter({ interpret: async () => reading({ name: "Collection", set, year }) });
        await assert.rejects(wrong("Pikachu McDonald's Collection 2021"), SearchInterpretationError);
    }
});

test("Find and Check Value ask for one year before calling the interpreter or falling back to a wider search", async () => {
    let calls = 0;
    const interpret = createSearchInterpreter({ interpret: async () => { calls++; return reading({ year: 1999 }); } });
    const unexpected = async (): Promise<never> => { calls++; throw Error("unexpected lookup"); };
    const deps = { plan: createSearchPlanner({ interpret, catalog: unexpected }), printings: unexpected, get: unexpected };
    for (const input of ["1999 Charizard 2021", "1999-2000 Charizard", "Charizard 1999 or 2000",
        "Charizard 1999–00", "Charizard 1999/2000", "Charizard not 1999", "Charizard 1999 or later",
        "Charizard not from 1999", "Charizard other than 1999", "Charizard pre-1999", "Charizard 1999 or before",
        "Charizard, not a 1999 card", "Charizard except the original 1999 print", "Charizard 1999 and newer",
        "Charizard 1999 onward", "1999 Charizard, not 1999", "Charizard 1999 or above",
        "Charizard isn't 1999", "Charizard don’t want 1999", "Charizard 1999 excluded", "Charizard 1999 no thanks",
        "Charizard before 1999", "Charizard older than 2000", "Charizard prior to 2000", "Charizard non-1999",
        "Charizard without 1999 copyright", "Charizard anything but 1999", "Charizard rather than 1999"]) {
        const clarify = (error: unknown) => error instanceof SearchInputError && /one release year/i.test(error.message);
        await assert.rejects(deps.plan({ input }), clarify, input);
        await assert.rejects(findCardForValue(input, undefined, deps), clarify, input);
    }
    assert.equal(calls, 0);
});

test("a negated finish does not negate the year", async () => {
    const interpret = createSearchInterpreter({ interpret: async () => reading({ finish: "holo" }) });
    for (const input of ["1999 Charizard holo not reverse holo", "Charizard holo not reverse holo 1999",
        "Charizard holo not reverse holo from 1999"]) {
        const result = await interpret(input);
        assert.equal(result.year, 1999);
        assert.equal(result.criteria.finish, "holo");
    }
    await assert.rejects(interpret("Charizard holo not reverse holo and not 1999"), /one release year/);
    const plain = createSearchInterpreter({ interpret: async () => reading() });
    assert.equal((await plain("Charizard no creases 1999")).year, 1999);
    assert.equal((await interpret("Charizard from 1999 holo")).year, 1999);
});

test("purpose after a year is not a range, but an actual date range still needs clarification", async () => {
    const read = createSearchInterpreter({ interpret: async input => reading({ year: 1999, finish: input.includes("holo") ? "holo" : null }) });
    for (const input of ["Find a Charizard from 1999 to add to my collection", "Charizard holo 1999 to grade"])
        assert.equal((await read(input)).year, 1999);
    for (const end of ["2000", "00", "today", "now", "present", "date", "the present"])
        await assert.rejects(read("Charizard 1999 to " + end), /one release year/i);
});

test("a missing model year cannot turn an excluded year or range into a required year", async () => {
    let reads = 0;
    const interpret = createSearchInterpreter({ interpret: async () => { reads++; return reading(); } });
    const unexpected = async (): Promise<never> => { throw new Error("unexpected lookup"); };
    const deps = { plan: createSearchPlanner({ interpret, catalog: unexpected }), printings: unexpected, get: unexpected };
    for (const words of ["everything but 1999", "isnt 1999", "1999-present", "1999 – today", "1999 up"]) {
        const input = "Charizard " + words;
        await assert.rejects(interpret(input), SearchInputError, input);
        await assert.rejects(findCardForValue(input, undefined, deps), SearchInputError, input);
    }
    assert.equal(reads, 0);
    for (const words of ["1999 up for sale", "1999 - Base Set", "1999 to add to my collection"])
        assert.equal((await interpret("Charizard " + words)).year, 1999);
});

test("condition and centering ratings cannot replace a collector fraction", async () => {
    const read = (number: string, set: string | null = null) => createSearchInterpreter({ interpret: async () => reading({ number, set }) });
    for (const [input, set, rating] of [
        ["Charizard 4/102 9/10 condition", null, "9/10"],
        ["Charizard 4/102 base set, 10/10 centering", "Base Set", "10/10"],
        ["Charizard 9 / 10 condition 4/102", null, "9/10"],
    ] as const) {
        assert.equal((await read("4/102", set)(input)).criteria.number, "4/102");
        await assert.rejects(read(rating, set)(input), /collector number/);
    }
    assert.equal((await read("9/10")("Charizard 9/10")).criteria.number, "9/10");
    for (const input of ["Charizard 4/102 or 9/10", "Charizard 4/102 #9/10 condition", "Charizard 4/102 9/11 condition"])
        await assert.rejects(read("4/102")(input), /one card number/i);
});

test("Check Value passes a single user's year to the catalog even when the AI drops it", async () => {
    const years: (number | undefined)[] = [];
    const plan = createSearchPlanner({
        interpret: createSearchInterpreter({ interpret: async () => reading() }),
        catalog: async query => { years.push(query.year); return { status: "not-found", candidates: [], truncated: false }; },
        photoEditions: async choices => choices,
    });
    const result = await findCardForValue("1999 Charizard", undefined, {
        plan, printings: async () => [], get: async () => { throw Error("unexpected price call"); },
    });
    assert.deepEqual(years, [1999]);
    assert.deepEqual(result.options, []);
});

test("year repair never accepts malformed responses or repairs any other identity field", async () => {
    const valid = reading({ year: 2000, set: "Base Set", number: "4/102", edition: "unlimited", finish: "holo", grader: "PSA", grade: "9" });
    const input = "1999 Charizard Base Set 4/102 unlimited holo PSA 9";
    const { year: missing, ...withoutYear } = valid;
    const read = (answer: unknown) => createSearchInterpreter({ interpret: async () => answer });
    assert.equal((await read(valid)(input)).year, 1999);
    await assert.rejects(read(withoutYear)(input), SearchInterpretationError);
    for (const change of [{ year: "1999" }, { year: 1999.5 }, { year: 0 }, { name: "Charizard 2000" }, { set: "Base Set 2000" },
        { number: "4/130" }, { condition: "near-mint" }, { unsupported: ["other constraints"] }])
        await assert.rejects(read({ ...valid, ...change })(input), SearchInterpretationError);
    await assert.rejects(read(reading({ number: "1999" }))("1999 Charizard"), /collector number/);
    await assert.rejects(read(reading())("Charizard #1999"), /collector number/);
    await assert.rejects(read(reading())("1999 Blaine's Charizard"), /printed name/);
});

test("typed finish, edition, condition and grade win over a different AI reading", () => {
    const wrong = [{ finish: null }, { finish: "reverse-holo" }, { edition: null }, { edition: "shadowless" },
        { condition: null }, { condition: "mint" }, { condition: "mint-or-near-mint" }, { grader: "raw" }];
    for (const [name, number, input] of [
        ["Alakazam", "1/102", "Alakazam 1/102 Base Set Unlimited, holo, near mint"],
        ["Nidoking", "11/102", "Nidoking 11/102 Base Set Unlimited holo NM"],
        ["Nidoking", "11/102", "Near mint Nidoking 11/102 Base Set, holo, unlimited"]])
        for (const change of [{}, ...wrong]) {
            const answer = reading({ name, set: "Base Set", number, finish: "holo", edition: "unlimited", condition: "near-mint", ...change });
            assert.deepEqual(validateInterpretation(answer, input).criteria,
                { name, set: "Base Set", number, finish: "holo", edition: "unlimited", condition: "near-mint" });
        }
    const psa = validateInterpretation(reading({ grader: "CGC", grade: "10" }), "Charizard PSA 9").criteria;
    assert.deepEqual([psa.grader, psa.grade], ["PSA", "9"]);
    // A finish, edition or condition that only the AI saw is still refused.
    for (const extra of [{ finish: "holo" }, { edition: "unlimited" }, { condition: "mint" }])
        assert.throws(() => validateInterpretation(reading(extra), "Charizard"), /changed a requested/);
});

test("explicit set, number, finish and printing survive natural wording", () => {
    const result = validateInterpretation(reading({ set: "Base Set", number: "4/102", finish: "holo", edition: "first-edition" }),
        "Find me the best Charizard Base Set 4/102 first edition holo");
    assert.deepEqual(result.criteria, { name: "Charizard", set: "Base Set", number: "4/102", finish: "holo", edition: "first-edition" });
    assert.deepEqual(result.ambiguous, []);
});
test("missing identity is never invented from model memory", () => {
    for (const change of [{ set: "Base Set" }, { number: "4/102" }, { edition: "unlimited" }]) {
        assert.throws(() => validateInterpretation(reading({ year: 1999, finish: "holo", ...change }), "1999 Charizard holo"), SearchInterpretationError);
    }
});
test("omitted collector numbers and stripped printed forms are rejected", () => {
    assert.throws(() => validateInterpretation(reading({ finish: "holo" }), "1999 Charizard holo"));
    assert.throws(() => validateInterpretation(reading(), "Charizard #4/102"));
    assert.throws(() => validateInterpretation(reading({ finish: "holo" }), "Dark Charizard holo"));
    assert.throws(() => validateInterpretation(reading({ finish: "holo" }), "Blaine's Charizard holo"));
    assert.throws(() => validateInterpretation(reading({ finish: "holo" }), "Charizard ex holo"));
    assert.throws(() => validateInterpretation(reading({ name: "Magikarp" }), "shining magikarp"), /omitted part/);
    assert.throws(() => validateInterpretation(reading({ name: "Vulpix" }), "Alolan Vulpix"), /omitted part/);
    assert.throws(() => validateInterpretation(reading({ name: "Garchomp" }), "Garchomp LV.X"), /omitted part/);
});
test("negation of wear and stamps leaves an explicit finish intact", () => {
    for (const [phrase,finish] of [["no creases holo","holo"],["no stamp holo","holo"],
        ["without whitening reverse holo","reverse-holo"],["no scratches or bends non-holo","non-holo"]] as const) {
        const text = "Charizard " + phrase;
        assert.equal(validateInterpretation(reading({finish}),text).criteria.finish,finish);
        for (const other of ["holo","reverse-holo","non-holo",null]) if (other !== finish)
            assert.throws(()=>validateInterpretation(reading({finish:other}),text),SearchInterpretationError);
    }
    for (const text of ["not the shiny reverse holo", "no stamp, not reverse holo", "without reverse holo",
        "no creases and not holo", "no holo or non-holo"]) {
        assert.throws(()=>validateInterpretation(reading({ finish:"holo" }),"Charizard "+text),SearchInterpretationError);
    }
});

test("a damage exclusion alone or at the end of a wear list never requests a damaged card", () => {
    for (const [phrase, finish] of [["not damaged", null], ["no creases or damaged", null],
        ["not DMG holo", "holo"], ["excluding damaged reverse holo", "reverse-holo"],
        ["no creases or damaged holo", "holo"],
        ["without bends and DMG reverse holo", "reverse-holo"], ["no scratches or damaged", null],
        ["no scratches and no damaged", null]] as const) {
        const text = "Charizard " + phrase;
        for (const condition of ["damaged", null] as const)
            assert.throws(() => validateInterpretation(reading({ finish, condition }), text), SearchInterpretationError);
        assert.equal(validateInterpretation(reading({ finish, condition: "exclude-damaged" }), text).criteria.condition, "exclude-damaged");
    }
    assert.equal(validateInterpretation(reading({ finish: "holo", condition: "damaged" }),
        "Charizard damaged holo").criteria.condition, "damaged");
});

test("Crystal Guardians keeps the requested holo and rejects the explicitly excluded reverse", async () => {
    const input = "Charizard 4/100 EX Crystal Guardians, holo, not reverse holo";
    const exact = { name: "Charizard", set: "EX Crystal Guardians", number: "4/100", finish: "holo" };
    let calls = 0;
    const interpret = createSearchInterpreter({ interpret: async () => { calls++; return reading(exact); } });
    assert.deepEqual((await interpret(input)).criteria, exact);
    assert.equal(calls, 1);
    for (const finish of ["reverse-holo", "non-holo", null])
        assert.throws(() => validateInterpretation(reading({ ...exact, finish }), input), /finish/);
    for (const change of [{ number: "4/102" }, { set: "EX Dragon" }, { edition: "first-edition" },
        { condition: "mint" }, { grader: "PSA", grade: "9" }])
        assert.throws(() => validateInterpretation(reading({ ...exact, ...change }), input), SearchInterpretationError);
});

test("ruling out a flaw or a lot keeps the finish named after it", () => {
    for (const flaw of ["no dents", "no major creases", "no surface scratches", "no creases or dents", "no edge wear", "no damage",
        "without print lines", "no writing", "no proxies", "no lots"])
        for (const finish of ["holo", "reverse-holo"])
            assert.equal(validateInterpretation(reading({ finish }), `Charizard ${flaw} ${finish.replace("-", " ")}`).criteria.finish, finish, flaw);
    for (const text of ["no dents or reverse holo", "not a reverse holo"])
        assert.throws(() => validateInterpretation(reading({ finish: "reverse-holo" }), "Charizard " + text), /finish/, text);
});

test("negated finishes do not choose another printing or weaken contradictory requests", () => {
    for (const phrase of ["Holo (Reverse)", "Holo (Rev)", "Holo [Rev.]", "Holo - Reverse",
        "Reverse - Holo", "Rev. - Holo", "Reverse  Holo", "ReverseHolo", "Rev. – Holo", "Reverse\tHolo"]) {
        assert.equal(validateInterpretation(reading({ finish: "reverse-holo" }), "Charizard " + phrase).criteria.finish, "reverse-holo", phrase);
        assert.equal(validateInterpretation(reading({ finish: "holo" }), "Charizard " + phrase).criteria.finish, "reverse-holo", phrase);
        assert.equal(validateInterpretation(reading({ finish: "holo" }), "Charizard holo, not " + phrase).criteria.finish, "holo", phrase);
    }
    assert.equal(validateInterpretation(reading({ finish: "holo", condition: "exclude-damaged" }),
        "Charizard no damaged holo").criteria.finish, "holo");
    for (const [text, finish] of [
        ["holo, not reverse", "holo"], ["not reverse holo, regular holo", "holo"],
        ["holographic — no reverse-holo", "holo"], ["non-holo, not reverse holo", "non-holo"],
        ["reverse holo, not regular holo", "reverse-holo"], ["rev. holo, not non-holo", "reverse-holo"],
        ["non holo, not holo", "non-holo"], ["holo, not a reverse holo", "holo"],
    ]) assert.equal(validateInterpretation(reading({ finish }), "Charizard " + text).criteria.finish, finish, text);
    for (const text of ["not reverse holo", "no holo", "holo or reverse holo", "holo, not holo", "non-holo and holo",
        "no reverse holo or non-holo", "without regular holo / reverse holo", "not the shiny reverse holo"])
        for (const finish of [null, "holo", "reverse-holo", "non-holo"])
            assert.throws(() => validateInterpretation(reading({ finish }), "Charizard " + text), /finish/, text);
});

test("grade, condition and reverse finish are distinct explicit constraints", () => {
    const result = validateInterpretation(reading({ finish: "reverse-holo", grader: "CGC", grade: "9.5" }), "Find Charizard reverse holo CGC 9.5");
    assert.equal(result.criteria.grader, "CGC");
    assert.equal(result.criteria.grade, "9.5");
    assert.equal(result.criteria.finish, "reverse-holo");
    assert.equal(validateInterpretation(reading({ condition: "near-mint", grader: "raw" }), "Charizard raw NM").criteria.condition, "near-mint");
});
test("unsupported language does not silently become an English query", () => {
    assert.throws(() => validateInterpretation(reading({ unsupported: ["Japanese"] }), "Japanese Charizard"));
    assert.throws(() => validateInterpretation(reading(), "Japanese Charizard"));
    assert.throws(() => validateInterpretation(reading({ grader: "PSA", grade: "9" }), "Japanese Charizard PSA 9"));
    assert.throws(() => validateInterpretation(reading({ grader: "PSA", grade: "9" }), "Charizard PSA 9 or TAG"));
    assert.throws(() => validateInterpretation(reading({ grader: "CGC", grade: "9" }), "Charizard CGC 9 or SGC"));
});
test("explicit price limits cannot be silently omitted, while best-deal wording remains supported", () => {
    for (const input of ["Charizard under $50", "Charizard under 50", "Charizard 50 dollars"])
        assert.throws(() => validateInterpretation(reading(), input), /read that price/);
    assert.equal(validateInterpretation(reading(), "Find the best deal on Charizard").criteria.name, "Charizard");
});

test("a typed budget becomes the price range, and the AI never sees it", async () => {
    const seen: string[] = [];
    const plan = createSearchInterpreter({ interpret: async text => { seen.push(text); return reading({ name: "Mewtwo" }); } });
    for (const [input, minPrice, maxPrice] of [["Mewtwo under $40", undefined, 40], ["Mewtwo between 20 and 40", 20, 40], ["Mewtwo at least 15 dollars", 15, undefined]] as const) {
        const { criteria, input: kept } = await plan(input);
        assert.deepEqual([criteria.minPrice, criteria.maxPrice, kept], [minPrice, maxPrice, input]);
    }
    assert.deepEqual(new Set(seen), new Set(["Mewtwo"]));
    // Two different limits, or a price with no card, are questions rather than guesses.
    await assert.rejects(plan("Mewtwo under $40 under $60"), /read that price/);
    await assert.rejects(plan("under $40"), /card's name/);
    assert.equal(seen.length, 3);
});
test("shorthand and \"or better\" reach the search as the condition, edition and grade they mean", async () => {
    const plan = (answer: object) => createSearchInterpreter({ interpret: async () => reading({ name: "Charizard", ...answer }) });
    assert.equal((await plan({})("Charizard near mint or better")).criteria.condition, "mint-or-near-mint");
    assert.equal((await plan({})("Charizard LP or better")).criteria.condition, "lightly-played-or-better");
    assert.equal((await plan({})("Charizard no damage")).criteria.condition, "exclude-damaged");
    assert.equal((await plan({ edition: "first-edition" })("Charizard 1st ed")).criteria.edition, "first-edition");
    assert.deepEqual((({ grader, grade }) => [grader, grade])((await plan({ grader: "BGS", grade: "9.5" })("Charizard beckett 9.5")).criteria), ["BGS", "9.5"]);
    const notMint = await plan({})("Charizard not mint");
    assert.equal(notMint.criteria.condition, undefined, "\"not mint\" never becomes mint");
    assert.match(notMint.notes[0]!, /not mint/);
});
test("a request that refuses damaged copies never searches for them", async () => {
    // Whatever condition the AI reports, only the wish in the words can come back.
    const conditions = async (words: string, finish: string | null = null) => {
        const accepted = new Set<string | undefined>();
        for (const condition of [null, "damaged", "exclude-damaged", "near-mint", "heavily-played"]) {
            try { accepted.add((await createSearchInterpreter({ interpret: async () => reading({ finish, condition }) })(`Charizard ${words}`)).criteria.condition); }
            catch (error) { assert.ok(error instanceof SearchInterpretationError, words); }
        }
        return [...accepted];
    };
    for (const words of ["not a damaged card", "not a damaged copy", "isn't damaged", "isnt damaged", "not heavily damaged", "un-damaged", "non-damaged",
        "never damaged", "no creases, bends or damaged", "no creases/damaged", "not creased or damaged", "no dents or damaged", "don't want damaged",
        "avoid damaged", "anything but damaged", "except for damaged", "-damaged", "no major damage", "damage-free"])
        assert.deepEqual(await conditions(words), ["exclude-damaged"], words);
    assert.deepEqual(await conditions("not a damaged holo", "holo"), ["exclude-damaged"]);
    for (const words of ["damaged", "damaged, not creased", "damaged no creases", "no stamp, damaged", "not mint, damaged"])
        assert.deepEqual(await conditions(words), ["damaged"], words);
    // A refusal that may not be about damage is a question, never a guess.
    for (const words of ["not only damaged", "no shadow damaged", "I don't mind damaged"]) assert.deepEqual(await conditions(words), [], words);
    // A grade already leaves damaged copies out, so it is the one that counts.
    assert.deepEqual(await conditions("near mint, not damaged"), ["near-mint"]);
    assert.deepEqual(await conditions("LP or better, not damaged"), ["lightly-played-or-better"]);
    assert.deepEqual(await conditions("no HP or damaged"), ["moderately-played-or-better"]);
    assert.deepEqual(await conditions("not LP or damaged"), ["exclude-damaged"]);
    const slab = await createSearchInterpreter({ interpret: async () => reading({ grader: "PSA", grade: "9" }) })("Charizard PSA 9 not damaged");
    assert.deepEqual([slab.criteria.grader, slab.criteria.grade, slab.criteria.condition], ["PSA", "9", undefined]);
});
test("AI unavailability never silently skips interpretation and aborted inputs do no work", async () => {
    const plan = createSearchInterpreter({ interpret: async () => { throw new Error("provider details"); } });
    for (const input of ["charizard", "Ampharos", "1999 Charizard holo"])
        await assert.rejects(plan(input), error => error instanceof SearchInterpretationError && error.status === 503 && !error.message.includes("provider details"));
    const controller = new AbortController(); controller.abort();
    await assert.rejects(plan("charizard", controller.signal), { name: "AbortError" });
    await assert.rejects(plan(""), SearchInterpretationError);
    await assert.rejects(plan("x".repeat(301)), SearchInterpretationError);
});
test("interpretation inherits original search attribution", async () => {
    const id = "a23e726a-0323-442a-bd36-e57d5bed6015";
    const plan = createSearchInterpreter({ interpret: async () => { assert.equal(getAiUsageContext().searchId, id); return reading({ year: 1999 }); } });
    await withAiUsageContext({ searchId: id }, () => plan("1999 Charizard"));
});
test("accepted response accounting survives browser cancellation without enabling another dispatch", async () => {
    const controller = new AbortController();
    const searchId = "a23e726a-0323-442a-bd36-e57d5bed6015";
    await withAiUsageContext({ searchId }, () => withAiDispatchSignal(controller.signal, async () => {
        controller.abort();
        let settled = false;
        await withAcceptedAiResponse(async () => {
            await Promise.resolve();
            // SQL spending mutations check this context when acquiring their lock.
            getAiDispatchSignal()?.throwIfAborted();
            assert.equal(getAiDispatchSignal(), undefined);
            assert.equal(getAiUsageContext().searchId, searchId);
            settled = true;
        });
        assert.equal(settled, true);
        assert.equal(getAiDispatchSignal(), controller.signal);
        assert.throws(() => getAiDispatchSignal()?.throwIfAborted(), { name: "AbortError" });
    }));
});

test("one spending guard: pause, per-search cap, cautious estimate, then the reported cost", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "spending-guard-"));
    try {
        const guard = createAiSpendingGuard({ directory });
        const searchId = "aa415852-6ef5-4a28-b191-e390f363547e";
        const body = { model: "gpt-5.4-mini", service_tier: "default", max_output_tokens: 900, input: "Charizard" };
        await assert.rejects(guard.reserve(body, { searchId }), { code: "AI_PAUSED" }, "no control file means paused");
        await guard.configure({ paused: false, perSearchCapUsd: 0.01 });
        const estimate = estimateRequestUsd(body);
        assert.ok(estimate > 0.004 && estimate < 0.01, "output tokens dominate a short request");
        const reservation = await guard.reserve(body, { searchId });
        assert.equal((await guard.summary(searchId)).heldUsd, estimate);
        await guard.settle(reservation, { usage: { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 0 } } });
        const after = await createAiSpendingGuard({ directory }).summary(searchId);
        assert.equal(after.heldUsd, 0); assert.equal(after.settledUsd, 0.000165); assert.equal(after.unsettledAttempts, 0);
        await assert.rejects(guard.reserve({ ...body, max_output_tokens: 10000 }, { searchId }), { code: "AI_BUDGET" });
        await guard.configure({ paused: true, perSearchCapUsd: null, pauseReason: "Paused by me" });
        await assert.rejects(guard.reserve(body, { searchId }), /Paused by me/);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test("search stages reserve room for ranking and share concurrent holds across restarts", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "search-cost-"));
    try {
        const guard = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await guard.configure({ paused: false, perSearchCapUsd: null });
        const search = { searchId: "2279715a-0714-413d-b4f5-04cbd8775d59" };
        const plan = search;
        const body = (output: number) => ({ model: "gpt-6-luna", max_output_tokens: output });
        await guard.reserve(body(16000), plan, "prepare");
        await assert.rejects(guard.reserve(body(5000), plan, "prepare"), SearchCostLimitError);
        const attempts = await Promise.allSettled(Array.from({ length: 4 }, () => guard.reserve(body(100000), search, "review")));
        assert.equal(attempts.filter(r => r.status === "fulfilled").length, 3);
        const reopened = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await assert.rejects(reopened.reserve(body(100000), search, "review"), SearchCostLimitError);
        await reopened.reserve(body(100000), search, "verify");
        await assert.rejects(reopened.reserve(body(50000), search, "verify"), SearchCostLimitError);
        await reopened.reserve(body(60000), search, "compare");
        for (const stage of ["compare", "chat", "verify", "review"] as const)
            await assert.rejects(reopened.reserve(body(30000), search, stage), SearchCostLimitError);
        assert.ok((await reopened.summary()).committedUsd <= 0.25);
        assert.equal((await reopened.summary(search.searchId)).attempts, 6);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test("POKESCOUT_AI_LIMITS=off lifts stage ceilings and the per-search cap but keeps the daily budget", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "search-cost-"));
    const saved = { limits: process.env.POKESCOUT_AI_LIMITS, daily: process.env.POKESCOUT_DAILY_AI_USD };
    process.env.POKESCOUT_AI_LIMITS = "off"; process.env.POKESCOUT_DAILY_AI_USD = "1";
    try {
        const guard = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await guard.configure({ paused: false, perSearchCapUsd: 0.05 });
        const search = { searchId: "8f0e6a8e-3d8a-4b4e-9a7e-0c1d2e3f4a5b" };
        const body = (output: number) => ({ model: "gpt-6-luna", max_output_tokens: output });
        for (let i = 0; i < 3; i++) await guard.reserve(body(500000), search, "review");
        assert.ok((await guard.summary(search.searchId)).heldUsd > 0.25);
        await assert.rejects(guard.reserve(body(2000000), search, "review"), /daily AI budget/);
    } finally {
        for (const [key, value] of [["POKESCOUT_AI_LIMITS", saved.limits], ["POKESCOUT_DAILY_AI_USD", saved.daily]] as const)
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test("a graded Find search stops at 25 cents with the stage ceilings on or off, later chat included", async () => {
    const saved = { limits: process.env.POKESCOUT_AI_LIMITS, daily: process.env.POKESCOUT_DAILY_AI_USD };
    process.env.POKESCOUT_DAILY_AI_USD = "100";
    try {
        for (const limits of ["off", "on"]) {
            process.env.POKESCOUT_AI_LIMITS = limits;
            const directory = await fs.mkdtemp(path.join(os.tmpdir(), "graded-cost-"));
            try {
                const guard = createAiSpendingGuard({ directory, holdWaitMs: 0 });
                await guard.configure({ paused: false, perSearchCapUsd: null });
                const search = { searchId: "4c7b1a90-2e5d-4f6a-8b3c-9d0e1f2a3b4c", buyNow: true };
                const read = () => guard.reserve({ model: "gpt-6-luna", service_tier: "default", max_output_tokens: 80_000 }, search, "review");
                await assert.rejects(async () => { for (let i = 0; i < 60; i++) await read(); }, SearchCostLimitError);
                const { committedUsd } = await guard.summary(search.searchId);
                assert.ok(committedUsd > 0.15 && committedUsd <= 0.2, `${limits}: ${committedUsd} leaves room for the comparison`);
                await assert.rejects(async () => { for (let i = 0; i < 60; i++) await guard.reserve({ model: "gpt-6-luna", max_output_tokens: 20_000 }, { searchId: search.searchId }, "chat"); }, SearchCostLimitError);
                const total = await guard.summary(search.searchId);
                assert.ok(total.committedUsd > 0.2 && total.committedUsd <= 0.25, `${limits}: ${total.committedUsd}`);
                assert.equal(total.capUsd, 0.25);
            } finally { await fs.rm(directory, { recursive: true, force: true }); }
        }
    } finally {
        for (const [key, value] of [["POKESCOUT_AI_LIMITS", saved.limits], ["POKESCOUT_DAILY_AI_USD", saved.daily]] as const)
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
});

test("a configured cap can tighten the hard ungraded search budget", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "search-cost-"));
    try {
        const guard = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await guard.configure({ paused: false, perSearchCapUsd: 0.12 });
        const raw = { searchId: "5d9e2c41-0f3b-4a7e-8c6d-2b1a0e9f8d7c", rawSearch: true };
        const body = (output: number) => ({ model: "gpt-6-luna", service_tier: "default", max_output_tokens: output });
        for (let i = 0; i < 3; i++) await guard.reserve(body(68_000), raw, "review");
        assert.ok((await guard.summary(raw.searchId)).committedUsd > 0.10);
        await assert.rejects(guard.reserve(body(68_000), raw, "review"), /spending cap/);
        await assert.rejects(guard.reserve(body(600000), { searchId: "6e0f3d52-1a4c-4b8f-9d7e-3c2b1f0a9e8d" }, "review"), SearchCostLimitError);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test("[critical:openai] the raw 25 cent cap survives restart and applies even with administrator-style limit exemptions", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "raw-cost-"));
    const previous = { limits: process.env.POKESCOUT_AI_LIMITS, daily: process.env.POKESCOUT_DAILY_AI_USD, tier: process.env.POKESCOUT_AI_TIER };
    process.env.POKESCOUT_AI_LIMITS = "off"; process.env.POKESCOUT_DAILY_AI_USD = "100"; process.env.POKESCOUT_AI_TIER = "fast";
    try {
        const guard = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await guard.configure({ paused: false, perSearchCapUsd: null });
        const searchId = "a1e2c341-0f3b-4a7e-8c6d-2b1a0e9f8d7c";
        const raw = { searchId, rawSearch: true }, body = (output: number) => ({ model: "gpt-6-luna", max_output_tokens: output });
        await guard.reserve(body(80_000), raw, "review");
        await guard.reserve(body(80_000), raw, "review");
        await assert.rejects(guard.reserve(body(80_000), raw, "review"), SearchCostLimitError, "leave room to finish the comparison");
        const reopened = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await reopened.reserve(body(55_000), { searchId }, "compare");
        await assert.rejects(reopened.reserve(body(45_000), { searchId }, "chat"), SearchCostLimitError, "later work cannot bypass the persisted raw cap");
        assert.ok((await reopened.summary(searchId)).committedUsd <= 0.25);
        await reopened.configure({ paused: false, perSearchCapUsd: 0.10 });
        await assert.rejects(reopened.reserve(body(120_000), { searchId: "c1e2c341-0f3b-4a7e-8c6d-2b1a0e9f8d7c", rawSearch: true }, "review"), /spending cap/, "a lower configured cap still applies");
    } finally {
        for (const [key, value] of [["POKESCOUT_AI_LIMITS", previous.limits], ["POKESCOUT_DAILY_AI_USD", previous.daily], ["POKESCOUT_AI_TIER", previous.tier]] as const)
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test("invalid raw spending evidence fails closed instead of bypassing the cap", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "raw-cost-invalid-"));
    try {
        const guard = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await guard.configure({ paused: false, perSearchCapUsd: null });
        const searchId = "b1e2c341-0f3b-4a7e-8c6d-2b1a0e9f8d7c", file = path.join(directory, "ai-spending-v2.json");
        const corrupt = JSON.stringify({ version: 2, searches: { [searchId]: { spentUsd: "unknown", heldUsd: 0, attempts: 0, open: {} } } });
        await fs.writeFile(file, corrupt);
        await assert.rejects(guard.reserve({ model: "gpt-6-luna", max_output_tokens: 1000 }, { searchId, rawSearch: true }, "review"), { code: "AI_ACCOUNTING" });
        assert.equal(await fs.readFile(file, "utf8"), corrupt);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test("concurrent raw requests share one review budget across guard instances", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "raw-cost-concurrent-"));
    const previous = { limits: process.env.POKESCOUT_AI_LIMITS, daily: process.env.POKESCOUT_DAILY_AI_USD, tier: process.env.POKESCOUT_AI_TIER };
    process.env.POKESCOUT_AI_LIMITS = "off"; process.env.POKESCOUT_DAILY_AI_USD = "100"; process.env.POKESCOUT_AI_TIER = "fast";
    try {
        const a = createAiSpendingGuard({ directory, holdWaitMs: 0 }), b = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await a.configure({ paused: false, perSearchCapUsd: null });
        const context = { searchId: "d1e2c341-0f3b-4a7e-8c6d-2b1a0e9f8d7c", rawSearch: true };
        const results = await Promise.allSettled(Array.from({ length: 8 }, (_, index) => (index % 2 ? a : b).reserve(
            { model: "gpt-6-luna", max_output_tokens: 80_000 }, context, "review")));
        assert.equal(results.filter(result => result.status === "fulfilled").length, 2);
        assert.ok(results.filter(result => result.status === "rejected").every(result => result.reason instanceof SearchCostLimitError));
        assert.ok((await a.summary(context.searchId)).committedUsd <= 0.20);
    } finally {
        for (const [key, value] of [["POKESCOUT_AI_LIMITS", previous.limits], ["POKESCOUT_DAILY_AI_USD", previous.daily], ["POKESCOUT_AI_TIER", previous.tier]] as const)
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test("raw image workers reserve the full documented context bound before dispatch", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "raw-image-bound-"));
    const previous = { limits: process.env.POKESCOUT_AI_LIMITS, daily: process.env.POKESCOUT_DAILY_AI_USD, tier: process.env.POKESCOUT_AI_TIER };
    process.env.POKESCOUT_AI_LIMITS = "off"; process.env.POKESCOUT_DAILY_AI_USD = "100"; process.env.POKESCOUT_AI_TIER = "fast";
    try {
        const a = createAiSpendingGuard({ directory, holdWaitMs: 0 }), b = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await a.configure({ paused: false, perSearchCapUsd: null });
        const context = { searchId: "d1e2c341-0f3b-4a7e-8c6d-2b1a0e9f8d7d", rawSearch: true };
        const body = { model: "gpt-6-luna", service_tier: "priority", max_output_tokens: 9000,
            input: [{ type: "input_image", image_url: "data:image/jpeg;base64,AA==", detail: "high" }] };
        const results = await Promise.allSettled(Array.from({ length: 8 }, (_, index) => (index % 2 ? a : b).reserve(body, context, "review")));
        const accepted = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
        assert.equal(accepted.length, 0, "an uncounted image could exceed the entire allowance");
        assert.ok(results.filter(result => result.status === "rejected").every(result => result.reason instanceof SearchCostLimitError));
        assert.equal((await a.summary(context.searchId)).capUsd, 0.25);
        assert.equal((await a.summary(context.searchId)).committedUsd, 0);
        await assert.rejects(a.reserve(body, context, "review"), SearchCostLimitError);
        const comparison = await a.reserve({ model: "gpt-6-luna", max_output_tokens: 900 }, context, "compare");
        assert.ok(comparison, "the final comparison can still use its reserved budget");
    } finally {
        for (const [key, value] of [["POKESCOUT_AI_LIMITS", previous.limits], ["POKESCOUT_DAILY_AI_USD", previous.daily], ["POKESCOUT_AI_TIER", previous.tier]] as const)
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test("raw reservations retain their hold if the receipt omits its billing tier", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "raw-unknown-tier-"));
    try {
        const guard = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await guard.configure({ paused: false, perSearchCapUsd: null });
        const context = { searchId: "d1e2c341-0f3b-4a7e-8c6d-2b1a0e9f8d7e", rawSearch: true };
        const reservation = await guard.reserve({ model: "gpt-6-luna", max_output_tokens: 9000,
            input: [{ type: "input_image", image_url: "data:image/jpeg;base64,AA==" }] }, context, "review", undefined, 1000);
        const held = (await guard.summary(context.searchId)).heldUsd;
        await guard.settle(reservation, { usage: { input_tokens: 1, output_tokens: 1 } });
        assert.equal((await guard.summary(context.searchId)).settledUsd, held);
        assert.equal(reportedUsd("gpt-6.1-terra", { service_tier: "priority", usage: { input_tokens: 300_000, output_tokens: 1000 } }), 1.215);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test("a request that fits once other holds settle waits for them instead of ending the search", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "search-cost-"));
    try {
        const guard = createAiSpendingGuard({ directory, holdWaitMs: 5000 });
        await guard.configure({ paused: false, perSearchCapUsd: null });
        const search = { searchId: "8c1f1d2e-7a55-4c3b-9d0e-1f2a3b4c5d6e" };
        const body = (output: number) => ({ model: "gpt-6-luna", max_output_tokens: output });
        const first = await guard.reserve(body(300000), search, "review");
        const waiting = guard.reserve(body(100000), search, "review");
        await new Promise(resolve => setTimeout(resolve, 300));
        await guard.settle(first, { usage: { input_tokens: 1000, output_tokens: 1000 }, service_tier: "flex" });
        await waiting;
        await assert.rejects(guard.reserve(body(400000), search, "review"), SearchCostLimitError, "spending alone above the ceiling never waits");
        const stopped = new AbortController();
        const blocked = guard.reserve(body(360000), search, "review", stopped.signal);
        stopped.abort();
        await assert.rejects(blocked);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test("raw image workers wait for their own in-flight daily reservations to settle", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "raw-daily-holds-"));
    const previous = { daily: process.env.POKESCOUT_DAILY_AI_USD, tier: process.env.POKESCOUT_AI_TIER };
    process.env.POKESCOUT_DAILY_AI_USD = "0.018";
    process.env.POKESCOUT_AI_TIER = "fast";
    try {
        const guard = createAiSpendingGuard({ directory, holdWaitMs: 5000 });
        await guard.configure({ paused: false, perSearchCapUsd: null });
        const context = { searchId: "6b1f1d2e-7a55-4c3b-9d0e-1f2a3b4c5d6e", rawSearch: true };
        const body = { model: "gpt-6-luna", max_output_tokens: 9000,
            input: [{ type: "input_image", image_url: "data:image/jpeg;base64,AA==" }] };
        const first = await guard.reserve(body, context, "review", undefined, 1000);
        const second = guard.reserve(body, context, "review", undefined, 1000);
        await new Promise(resolve => setTimeout(resolve, 300));
        await guard.settle(first, { service_tier: "priority", usage: { input_tokens: 1000, output_tokens: 1000,
            input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } } });
        const held = await second;
        assert.ok(held);
        assert.ok((await guard.sharedDailyBudget()).committedUsd <= 0.018);
        assert.ok((await guard.summary(context.searchId)).committedUsd <= 0.25);
    } finally {
        for (const [key, value] of [["POKESCOUT_DAILY_AI_USD", previous.daily], ["POKESCOUT_AI_TIER", previous.tier]] as const)
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test("concurrent counted image requests cannot reserve or settle beyond the raw cap", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "raw-counted-cap-"));
    const previous = { daily: process.env.POKESCOUT_DAILY_AI_USD, tier: process.env.POKESCOUT_AI_TIER };
    process.env.POKESCOUT_DAILY_AI_USD = "100"; process.env.POKESCOUT_AI_TIER = "fast";
    try {
        const guard = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await guard.configure({ paused: false, perSearchCapUsd: null });
        const context = { searchId: "7b1f1d2e-7a55-4c3b-9d0e-1f2a3b4c5d6e", rawSearch: true };
        const body = { model: "gpt-6-luna", service_tier: "default", max_output_tokens: 9000,
            input: [{ type: "input_image", image_url: "data:image/jpeg;base64,AA==" }] };
        const results = await Promise.allSettled(Array.from({ length: 500 }, () => guard.reserve(body, context, "review", undefined, 5000)));
        const accepted = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
        assert.equal(accepted.length, Math.floor(0.20 / reserveRawRequestUsd(body, 5000, "standard")), "standard raw reviews must not reserve Fast prices");
        assert.ok(results.some(result => result.status === "rejected"), "the review budget still stops excess work");
        assert.ok((await guard.summary(context.searchId)).committedUsd <= 0.20);
        await Promise.all(accepted.map(item => guard.settle(item, { service_tier: "default", usage: {
            input_tokens: 9096, output_tokens: 9000, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 9096,
                cache_write_tokens_details: { ttl_30m_tokens: 0, ttl_12h_tokens: 9096 } } } })));
        assert.ok((await guard.summary(context.searchId)).settledUsd <= 0.25);
    } finally {
        for (const [key, value] of [["POKESCOUT_DAILY_AI_USD", previous.daily], ["POKESCOUT_AI_TIER", previous.tier]] as const)
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test("Luna preflight and settlement include long-context rates and actual Flex tier", () => {
    const usage = { input_tokens: 300000, output_tokens: 2000, input_tokens_details: { cached_tokens: 10000, cache_write_tokens: 20000 } };
    assert.equal(reportedUsd("gpt-6-luna", { usage, service_tier: "flex" }), 0.03035);
    assert.ok(estimateRequestUsd({ model: "gpt-6-luna", max_output_tokens: 2000, input: "x".repeat(300000) }) > 0.076);
});

test("photos raise the estimate, incomplete receipts keep it, and an unknown model is refused", () => {
    const image = { model: "gpt-5.4-mini", max_output_tokens: 100, input: [{ role: "user", content: [{ type: "input_image", image_url: "data:image/jpeg;base64,AAAA" }] }] };
    assert.ok(estimateRequestUsd(image) > estimateRequestUsd({ ...image, input: "x" }) + 0.002);
    assert.equal(reportedUsd("gpt-5.4-mini", { usage: { input_tokens: 10 } }), null);
    assert.throws(() => estimateRequestUsd({ model: "unknown-model", max_output_tokens: 10 }), { code: "AI_INPUT_PREFLIGHT" });
});

test("a grade never supplies a missing collector number", () => {
    const psa = reading({ grader: "PSA", grade: "8.5" });
    assert.equal(validateInterpretation(psa, "Charizard PSA grade 8.5").criteria.grade, "8.5");
    assert.throws(() => validateInterpretation({ ...psa, number: "8" }, "Charizard PSA 8.5"), /collector number/);
    assert.equal(validateInterpretation({ ...psa, number: "4/102" }, "Charizard 4/102 PSA 8.5").criteria.number, "4/102");
});

test("a set's own words aren't taken for part of the card's name", () => {
    const read = (text: string, name: string, set: string | null) => validateInterpretation(reading({ name, set, number: "179/132" }), text + " 179/132").criteria;
    for (const set of ["Mega Evolution", "Shining Fates", "Shining Legends", "Paldean Fates", "Champion's Path", "Champion’s Path", "Dark Explorers", "Forbidden Light", "Legend Maker"])
        for (const name of ["Lucario", "Mega Lucario ex", "Charizard-EX", "Dark Gengar"]) for (const text of [`${name} ${set}`, `${set} ${name}`])
            assert.deepEqual([read(text, name, set).name, read(text, name, set).set], [name, set], text);
    assert.equal(validateInterpretation(reading({ name: "Mega Lucario ex", set: "Mega Evolution", number: "179/132", finish: "holo" }), "Mega Lucario ex 179/132 Mega Evolution, holo").criteria.finish, "holo");
    assert.equal(read("Mega Charizard X ex Mega Evolution Phantasmal Flames", "Mega Charizard X ex", "Phantasmal Flames").name, "Mega Charizard X ex");
    // The name still has to be whole, also when the set shares its words.
    for (const [text, name, set] of [["Mega Lucario ex Mega Evolution", "Lucario ex", "Mega Evolution"], ["Shining Mew Shining Legends", "Mew", "Shining Legends"], ["Deoxys ex", "Deoxys", "Deoxys"], ["Deoxys Deoxys ex", "Deoxys", "Deoxys"], ["Deoxys ex Deoxys", "Deoxys", "Deoxys"],
        ["Dark Charizard", "Charizard", "Dark"], ["Lucario Mega Evolution", "Lucario", null]] as const)
        assert.throws(() => read(text, name, set), /omitted part/, text);
});

test("a misspelled name and set are settled before the reading, so the set it finds was asked for", async () => {
    const plan = createSearchInterpreter({ interpret: async text => { assert.equal(text, "Gengar Fossil"); return reading({ name: "Gengar", set: "Fossil" }); } });
    const { criteria, notes } = await plan("gengr fosil");
    assert.deepEqual([criteria.name, criteria.set], ["Gengar", "Fossil"]);
    assert.deepEqual(notes, ["Read “fosil” as Fossil.", "Read “gengr” as Gengar."]);
});
