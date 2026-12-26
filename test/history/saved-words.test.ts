import { PHOTO_GRADES_SHOWN } from "../../shared/photo-grades.ts";
import assert from "node:assert/strict";
import test from "node:test";
import type { HistoryEntry } from "../../shared/history.ts";
import { fitsSaved, readSaved, savedChoices, savedEntry, stateName, suggestSaved, writeSaved, type SavedCard } from "../../shared/saved-words.ts";

const card = (name: string, set: string, more: string, ...states: string[]): SavedCard => ({ name, set, more, states, image: null });
const cards = [card("Charizard", "Base Set", "4/102 Unlimited", "Near mint"), card("Charizard", "Base Set", "4/102", "PSA 9"), card("Charizard", "Base Set 2", "4/130", "Near mint"), card("Dark Charizard", "Team Rocket", "4/82", "Lightly played"), card("Flabébé", "Flashfire", "63/106"), card("Aquapolis", "Aquapolis", "")];
const lit = (text: string, from = cards) => readSaved(text, from).words.map(({ start, end }) => text.slice(start, end));
const found = (text: string) => { const reading = readSaved(text, cards); return cards.filter(item => fitsSaved(item, reading)).map(({ name, set }) => `${name} ${set}`); };
const suggested = (text: string) => suggestSaved(cards, text, count => String(count)).items.map(({ value, detail }) => [value, detail]);
const entry = (name: string, detail: string, result: HistoryEntry["result"] = { kind: "find", bestCents: null, copies: 0 }) => savedEntry({ id: "1", kind: result.kind === "auctions" ? "find" : result.kind, at: "", name, detail, imageUrl: null, result });

test("only the sets, conditions and grades among the saved cards light up", () => {
    assert.deepEqual(lit("charizard BASE SET nm"), ["BASE SET", "nm"]);
    assert.deepEqual(lit("base set 2 psa 9"), ["base set 2", "psa 9"]);
    assert.deepEqual(lit("charizard jungle psa 10 damaged"), []);
    assert.deepEqual(lit("base set 2", [cards[0]!]), [], "a set that isn't saved isn't read as another");
    assert.deepEqual(lit("near mint", [card("x", "", "", "Mint")]), []);
    assert.deepEqual(lit("fossil", [card("Fossil", "Lost Thunder", ""), card("Haunter", "Fossil", "6/62")]), [], "a card with the set's name could be meant");
});

test("a lit set or condition is exact, and the other words can be anywhere in the line", () => {
    assert.deepEqual(found("charizard base set"), ["Charizard Base Set", "Charizard Base Set"]);
    assert.deepEqual(found("base"), ["Charizard Base Set", "Charizard Base Set", "Charizard Base Set 2"]);
    assert.deepEqual(found("nm 4/130"), ["Charizard Base Set 2"]);
    assert.deepEqual(found("unlimited"), ["Charizard Base Set"]);
    assert.deepEqual(found("flabebe"), ["Flabébé Flashfire"]);
    assert.deepEqual(found("aquapolis"), ["Aquapolis Aquapolis"]);
    assert.equal(found("  ").length, cards.length);
});

test("each choice still offered has cards behind it, and is written so it reads back", () => {
    const choices = savedChoices(cards, readSaved("charizard near mint", cards));
    assert.deepEqual(choices.sets.map(({ value, count }) => [value, count]), [["Base Set", 1], ["Base Set 2", 1]]);
    assert.deepEqual(choices.states.map(({ value }) => value).sort(), ["Lightly played", "Near mint", "PSA 9"]);
    const write = (text: string, kind: "printing" | "condition", value: string) => writeSaved(text, readSaved(text, cards).words, kind, value);
    assert.equal(write("charizard base set nm", "printing", "Base Set 2"), "charizard Base Set 2 nm");
    assert.equal(write("charizard base set nm", "condition", "PSA 9"), "charizard base set PSA 9");
    assert.equal(write("charizard base set nm", "printing", ""), "charizard nm");
    assert.equal(write("", "condition", "PSA 9"), "PSA 9");
    for (const { value } of [...choices.sets, ...choices.states]) assert.deepEqual(lit(value), [value]);
});

test("suggestions finish a card's name, or the set or condition after it", () => {
    assert.deepEqual(suggested("char"), [["Charizard", "3"], ["Dark Charizard", "1"]]);
    assert.deepEqual(suggested("charizard ba"), [["charizard Base Set", "Set · 2"], ["charizard Base Set 2", "Set · 1"]]);
    assert.deepEqual(suggested("charizard base set p"), [], "one letter could start anything");
    assert.deepEqual(suggested("charizard base set ps"), [["charizard base set PSA 9", "1"]]);
    assert.deepEqual(suggested("flabe"), [["Flabébé", "1"]]);
    assert.deepEqual(suggested(" "), []);
});

test("a line of Recent cards gives its set, number and condition", () => {
    const read = (...args: Parameters<typeof entry>) => { const { set, more, states } = entry(...args); return [set, more, states]; };
    assert.deepEqual(read("Charizard", "Base Set · 4/102 · Unlimited · Reverse holo · Near mint"), ["Base Set", "4/102 Unlimited Reverse holo", ["Near mint"]]);
    assert.deepEqual(read("Gengar", "Fossil · 5/62 · Near Mint"), ["Fossil", "5/62", ["Near mint"]]);
    assert.deepEqual(read("Charizard ex", "151 · 199/165 · PSA 10"), ["151", "199/165", ["PSA 10"]]);
    assert.deepEqual(read("Pikachu", "58/102 · Any condition"), ["", "58/102 Any condition", []]);
    assert.deepEqual(read("Pikachu", "25 · Any but damaged"), ["", "25", ["Any but damaged"]]);
    assert.deepEqual(read("Mew", ""), ["", "", []]);
    assert.deepEqual(read("Aquapolis", "", { kind: "flip", flips: 0, bestProfitCents: null }), ["Aquapolis", "", []]);
    assert.deepEqual(read("Umbreon", "Evolving Skies · 215/203", { kind: "grade", psa: 9, cgc: 9.5, condition: "Mint" }), ["Evolving Skies", "215/203", PHOTO_GRADES_SHOWN ? ["PSA 9", "CGC 9.5"] : ["Mint"]]);
    assert.equal(stateName("Beckett 9.5"), "BGS 9.5");
});
