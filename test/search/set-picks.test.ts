import assert from "node:assert/strict";
import test from "node:test";
import { coverImages, matchingPicks, onlySet } from "../../client/src/components/find/set-picks.ts";
import { setPicks, shownPicks, type CardPrinting } from "../../shared/card-sets.ts";

const card = (set: string, year: number, number: string, name = "Charizard"): CardPrinting => ({ id: `${set}-${number}`, name, set, year, number, image: `${set} ${number}`, exact: name === "Charizard" });
const picks = setPicks([card("Base Set", 1999, "4/102"), card("Team Rocket", 2000, "4/82", "Dark Charizard"), card("Base Set 2", 2000, "4/130"), card("Generations", 2016, "11/83", "Charizard EX"),
    card("Evolutions", 2016, "12/108", "Charizard EX"), card("Evolutions", 2016, "11/108"), card("Obsidian Flames", 2023, "125/197", "Charizard ex"), card("Obsidian Flames", 2023, "223/197", "Charizard ex")]);
const found = (typed: string) => matchingPicks(picks, typed).map(({ pick, card }) => [pick.set, card?.number ?? pick.name]);

test("a set is one picture of the card asked for, and its other cards are found by number", () => {
    assert.deepEqual(shownPicks(picks).filter(pick => pick.set === "Evolutions").map(pick => pick.name), ["Charizard"]);
    assert.deepEqual(found("evol"), [["Evolutions", "Charizard"]]);
    assert.deepEqual(found("12/108"), [["Evolutions", "12/108"]]);
    assert.deepEqual(found("223"), [["Obsidian Flames", "223/197"]]);
});

test("a slip in the typing still finds the set, and nothing unrelated comes along", () => {
    for (const typed of ["evolutions", "evoltuions", "evoluions", "evvolutions", "evilutions", "evo"]) assert.deepEqual(found(typed), [["Evolutions", "Charizard"]], typed);
    assert.deepEqual(found("jungle"), []);
    assert.deepEqual(found("rocket").map(([set]) => set), ["Team Rocket"]);
});

test("the set is filled in only when nothing else fits", () => {
    assert.equal(onlySet(picks, { year: 1999 }), "Base Set");
    assert.equal(onlySet(picks, { year: 2000 }), "", "Dark Charizard could be meant");
    assert.equal(onlySet(picks, { year: 2023 }), "", "only a card with another name came out that year");
    assert.equal(onlySet(picks, { number: "4/130" }), "Base Set 2");
    assert.equal(onlySet(picks, { number: "4" }), "");
    assert.equal(onlySet(picks, { year: 1999, number: "4/130" }), "");
    assert.equal(onlySet(picks, {}), "");
});

test("the cards beside the search are a fan until the set is known", () => {
    assert.equal(coverImages(picks, "", "").length, 3);
    assert.deepEqual(coverImages(picks, "Base Set", ""), ["Base Set 4/102"]);
    assert.deepEqual(coverImages(picks, "Obsidian Flames", "223/197"), ["Obsidian Flames 223/197"]);
    assert.deepEqual(coverImages(picks, "Jungle", ""), []);
});
