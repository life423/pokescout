import assert from "node:assert/strict";
import test from "node:test";
import { rawConditionFilters, matchesRawCondition } from "../../shared/card-search.ts";
import { readSearchWords, takeSearchWords, wordFields, withWords, wordsFor } from "../../shared/search-words.ts";

const lit = (text: string) => readSearchWords(text).map(word => text.slice(word.start, word.end));

test("the words of a search light up as the details they set", () => {
    const text = "Charizard Base Set 4/102 1st ed holo PSA 9 under $300";
    assert.deepEqual(lit(text), ["Base Set", "4/102", "1st ed", "holo", "PSA 9", "under $300"]);
    assert.deepEqual(wordFields(readSearchWords(text)), { set: "Base Set", number: "4/102", edition: "first-edition", finish: "holo", grader: "PSA", grade: "9", maxPrice: 300 });
});

test("prices are read in the ways people type them", () => {
    const range = (text: string) => { const { minPrice = null, maxPrice = null } = wordFields(readSearchWords(text)); return [minPrice, maxPrice]; };
    for (const [text, min, max] of [["under $300", null, 300], ["max 300", null, 300], ["300 max", null, 300], ["$300", null, 300], ["up to $1,250.50", null, 1250.5], ["200-300", 200, 300],
        ["$50 to $2k", 50, 2000], ["between 20 and 40", 20, 40], ["over $50", 50, null], ["$50+", 50, null], ["over $50 under $300", 50, 300], ["50 dollars", null, 50]] as const)
        assert.deepEqual(range(`Pikachu ${text}`), [min, max], text);
});

test("card details that look like money stay card details", () => {
    for (const text of ["Pikachu 1999-2000", "Pikachu 1999-00", "Charizard from 1999", "Charizard 4/102", "Pikachu 60 HP", "Charizard PSA at least 9", "Mewtwo 151", "Pikachu #58"])
        assert.ok(!readSearchWords(text).some(word => word.kind === "price"), text);
});

test("a word stays plain when the search would not use it", () => {
    for (const text of ["Charizard not mint", "Charizard not reverse holo", "Charizard holo or reverse holo", "Gengar 120 HP", "Charizard PSA 9.5", "Charizard without creases or damaged corners"])
        assert.deepEqual(lit(text), [], text);
    assert.deepEqual(lit("Fossil"), [], "a set never starts the search");
    assert.deepEqual(lit("Charizard Base Set 2"), ["Base Set 2"]);
});

test("the whole phrase that leaves out damaged copies lights up, and an unclear one stays plain", () => {
    for (const phrase of ["not a damaged", "isn't damaged", "no creases, bends or damaged", "un-damaged", "-damaged"])
        assert.deepEqual([lit(`Raichu ${phrase}`), wordFields(readSearchWords(`Raichu ${phrase}`))], [[phrase], { condition: "exclude-damaged" }], phrase);
    assert.equal(takeSearchWords("Raichu not a damaged card").rest, "Raichu card");
    for (const phrase of ["not only damaged", "no shadow damaged"]) assert.deepEqual(lit(`Raichu ${phrase}`), [], phrase);
    assert.deepEqual(lit("Raichu near mint, not damaged"), ["near mint"]);
    assert.match(takeSearchWords("Raichu not LP or damaged").notes[0]!, /can't leave out “LP”/);
});

test("every choice writes words that read back as the same choice", () => {
    const choices = [...["first-edition", "shadowless", "unlimited"].map(edition => ["edition", { edition }] as const), ...["holo", "reverse-holo", "non-holo"].map(finish => ["finish", { finish }] as const),
        ...rawConditionFilters.slice(1).map(condition => ["condition", { condition }] as const), ["condition", { grader: "BGS", grade: "9.5" }] as const];
    for (const [kind, choice] of choices) assert.deepEqual(wordFields(readSearchWords(withWords("Raichu", kind, wordsFor(kind, choice)))), choice);
    assert.deepEqual(wordFields(readSearchWords(withWords("Raichu", "price", wordsFor("price", { minPrice: "50", maxPrice: "300" })))), { minPrice: 50, maxPrice: 300 });
});

test("changing a choice swaps its words and leaves the rest alone", () => {
    assert.equal(withWords("Raichu Near mint 14/102", "condition", "PSA 9"), "Raichu PSA 9 14/102");
    assert.equal(withWords("Raichu PSA 9 holo", "condition", ""), "Raichu holo");
    assert.equal(withWords("Raichu", "price", "under $300"), "Raichu under $300");
});

test("only the phrases settled here are cut from what the AI reads", () => {
    assert.deepEqual(takeSearchWords("Raichu 1st ed, LP or better, under $90"), { rest: "Raichu 1st edition", fields: { condition: "lightly-played-or-better", maxPrice: 90 }, notes: [] });
    assert.equal(takeSearchWords("Dark Raichu holo").rest, "Dark Raichu holo");
    assert.match(takeSearchWords("Raichu PSA 8 or better").notes[0]!, /one grade at a time/);
});

test("\"or better\" accepts better copies and turns away worse ones", () => {
    const passes = (filter: "lightly-played-or-better" | "moderately-played-or-better") => (["mint", "near-mint", "lightly-played", "moderately-played", "heavily-played", "damaged"] as const)
        .filter((condition, index) => matchesRawCondition(filter, { condition, grade: 9 - index }));
    assert.deepEqual(passes("lightly-played-or-better"), ["mint", "near-mint", "lightly-played"]);
    assert.deepEqual(passes("moderately-played-or-better"), ["mint", "near-mint", "lightly-played", "moderately-played"]);
    assert.equal(matchesRawCondition("lightly-played-or-better", { condition: null, grade: null }), false);
});
