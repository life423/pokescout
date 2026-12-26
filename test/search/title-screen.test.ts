import assert from "node:assert/strict";
import test from "node:test";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { titleNamesOtherCard } from "../../server/search/title-screen.ts";
import { numberInTitle } from "../../server/search/listing-title.ts";
import type { CardSearchRequest, SearchListing } from "../../shared/card-search.ts";

const row = (title: string) => ({ title }) as SearchListing;
const want = (name: string, number: string, set: string, changes: Partial<CardSearchRequest> = {}) =>
    parseCardSearch({ name, number, set, finish: "holo", edition: "unlimited", ...changes });

test("titles that plainly name another card are skipped before a photo check", () => {
    const raichu = want("Dark Raichu", "83/82", "Team Rocket"), charizard = want("Charizard", "4/102", "Base Set");
    for (const [title, target, reason] of [
        ["Dark Raichu 83/82 Team Rocket Japanese Holo", raichu, /isn't in English/], ["Dunkles Raichu Dark Raichu German 1. Auflage", raichu, /isn't in English/],
        ["わるいライチュウ Dark Raichu Holo", raichu, /isn't in English/], ["Dark Raichu and Dark Golbat 24/82 Team Rocket", raichu, /24\/82/],
        ["Charizard 006/165 Expedition", charizard, /006\/165/], ["Charizard Celebrations Classic Collection 4/102", charizard, /Celebrations/],
        ["Charizard 4/102 1st Edition Base Set", charizard, /1st Edition/],
        ["Dark Raichu 83/82 Team Rocket ITA", raichu, /isn't in English/], ["Dark Raichu Holo JP Rocket Gang", raichu, /isn't in English/],
        ["Dark Raichu 83/82 Prima Edizione", raichu, /isn't in English/], ["Pokemon Dark Raichu No.026 Holo", raichu, /isn't in English/],
        ["1999 Topps Charizard", charizard, /Topps/], ["Charizard Holofoil [30C - 4/102] NM", charizard, /30th Celebration/],
    ] as const) assert.match(titleNamesOtherCard(row(title), target) ?? "", reason, title);
});

test("a title that is unclear, mistyped or only mentions another card still gets its photo check", () => {
    const stay = (target: CardSearchRequest, ...titles: string[]) => { for (const title of titles) assert.equal(titleNamesOtherCard(row(title), target), null, title); };
    // Real listings whose photos showed the requested card.
    stay(want("Meganium", "10/111", "Neo Genesis"), "Meganium 11/111 Neo Genesis Unlimited Holo Rare Pokemon TCG 2000 EN");
    stay(want("Charmeleon", "24/102", "Base Set", { finish: "non-holo" }), "POKEMON CHARMELEON 124/102 UNCOMMON BASE SET LP CARD", "Charmeleon Uncommon Base Set 2 035/130 MP");
    stay(want("Alakazam", "1/130", "Base Set 2"), "Alakazam 001/102 Base Set 2 Holo NM");
    stay(want("Articuno", "17/62", "Fossil", { finish: "non-holo" }), "003PK17 - Articuno- 17/82 - Fossil - Rare =");
    stay(want("Sylveon ex", "156/131", "Prismatic Evolutions"), "Pokemon 30th Anniversary Sylveon ex 156/131 Prismatic Evolutions Holo SIR");
    stay(want("Charizard", "4/102", "30th Celebration"), "Charizard Holofoil [30C - 4/102] NM");
    stay(want("Chansey", "3/102", "Base Set"), "CHANSEY HOLO 3/102 POKÉMON BASE SET 2", "Chancey 1999 Pokemon Base Set Reverse Holo Card 3/102 LP");
    stay(want("Hitmonchan", "7/102", "Base Set"), "Hitmonchan 7/102 Base Set Holo HP - PSA 1 Contender!");
    stay(want("Dark Raichu", "83/82", "Team Rocket"), "Dark Raichu 083/082", "Dark Raichu #83 Team Rocket", "Dark Raichu Team Rocket Holo", "Dark Raichu 9/10 condition 12/24",
        "Dark Raichu 83/82 not Japanese", "Dark Raichu English, also have Japanese", "Dark Raichu 83/82 not 1st Edition", "Dark Raichu 83/82 1st Edition?", "Dark Raichu 5/82 or 83/82",
        "Dark Raichu 83/82 Gym Challenge 2002", "Dark Raichu [ENG] Ships from JP", "Dark Raichu 1 EDIZIONE - INGLESE", "Dark Raichu 83/82 Ships from DE",
        "Dark Raichu No.083 Team Rocket", "Dark Raichu 83/82 No.026", "carta pokemon Dark Raichu 83/82");
    stay(want("Pichu", "12/111", "Neo Genesis"), "Pichu 39/108 Neo Genesis");
    stay(want("Umbreon", "80/149", "Sun & Moon"), "Umbreon GX 80/149 Sun & Moon Base Set");
    stay(want("Dark Raichu", "83/82", "Team Rocket", { edition: "first-edition" }), "Dark Raichu 1st Edition 83/82", "Dark Raichu 83/82 Unlimited");
    stay(want("Dark Raichu", "83/82", "Team Rocket", { edition: "any" }), "Dark Raichu 1st Edition 83/82");
    stay(want("Mew", "8", "Wizards Black Star Promos", { edition: "any" }), "Mew 151/165 promo");
    stay(want("Charizard", "4/102", "Base Set", { grader: "PSA", grade: "9" }), "Charizard Japanese PSA 9 1st Edition");
});

test("the Jungle error card without a set symbol is another printing", () => {
    // Snorlax 11/64, December 26: the error card, $445, was shown as a pick for the ordinary Unlimited card at $180.
    const snorlax = want("Snorlax", "11/64", "Jungle");
    for (const title of ["Snorlax 11/64 Jungle Holo Rare NO SYMBOL Error 1999", "Snorlax No-Symbol 11/64", "Snorlax 11/64 Jungle missing set symbol"])
        assert.match(titleNamesOtherCard(row(title), snorlax) ?? "", /No Symbol/, title);
    for (const title of ["Snorlax 11/64 Holo Rare LP Jungle Symbol", "Snorlax 11/64 Jungle no 1st Edition symbol", "Snorlax No. 143 Jungle 11/64 set symbol"])
        assert.equal(titleNamesOtherCard(row(title), snorlax), null, title);
    assert.equal(titleNamesOtherCard(row("Chansey Base Set 3/102 (no symbol)"), want("Chansey", "3/102", "Base Set")), null, "no Base Set card has one");
});

test("words joined to the number by hyphens don't make it another card's number", () => {
    // Espeon H9/H32, December 25: this copy never got a photo check.
    const title = (text: string) => titleNamesOtherCard({ title: text } as Parameters<typeof titleNamesOtherCard>[0], { name: "Espeon", number: "H9/H32", set: "Aquapolis", finish: "holo" } as Parameters<typeof titleNamesOtherCard>[1]);
    assert.equal(title("Pokemon Card-Speon-Aquapolis-Holo-H9/H32-ENG-Played"), null);
    assert.notEqual(title("Pokemon Card-Umbreon-Skyridge-Holo-H30/H32-ENG"), null);
    assert.deepEqual(["Holo-4/102", "TG-05/TG-30 Pikachu", "SV49/SV94", "H09/H32"].map(text => numberInTitle(text)[0]), ["4/102", "TG-05/TG-30", "SV49/SV94", "H09/H32"]);
});
