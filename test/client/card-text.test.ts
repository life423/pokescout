import test from "node:test";
import assert from "node:assert/strict";
import { correctPokemonWord, suggestCards, tidyCardText } from "../../shared/card-text.ts";

test("nicknames name the card they mean, and the rest of the text stays", () => {
    assert.deepEqual(tidyCardText("moonbreon psa 10"), { text: "Umbreon VMAX 215/203 Evolving Skies psa 10", notes: ["Read “moonbreon” as Umbreon VMAX 215/203 Evolving Skies."] });
    assert.equal(tidyCardText("zard base set").text, "Charizard base set");
    assert.equal(tidyCardText("blastoise 1st ed").text, "blastoise 1st Edition");
    // A number already names the card: the nickname rule stays out of it.
    assert.equal(tidyCardText("umbreon alt art 95/203").text, "umbreon alt art 95/203");
});

test("misspelled Pokémon are fixed when one name is clearly meant; set words and real names are left alone", () => {
    assert.equal(correctPokemonWord("charzard"), "Charizard");
    assert.equal(correctPokemonWord("blastiose"), "Blastoise");
    for (const card of ["Team Magma's Groudon", "Team Magma's Houndoom ex", "Rocky Helmet", "Pikachu Holon Phantoms", "Steel Shelter"]) assert.equal(tidyCardText(card).text, card);
    assert.equal(correctPokemonWord("venasaur"), "Venusaur");
    for (const word of ["mewtwo", "fossil", "jungle", "evolving", "shadowless", "celebrations", "unlimited", "holo", "base", "mew"]) assert.equal(correctPokemonWord(word), null, word);
    assert.deepEqual(tidyCardText("lugia neo genesis"), { text: "lugia neo genesis", notes: [] });
});

test("a misspelled set beside a Pokémon is fixed when one set is clearly meant", () => {
    for (const [typed, read] of [["gengr fosil", "Gengar Fossil"], ["fosil gengar psa 9", "Fossil gengar psa 9"], ["lugia neo genisis", "lugia Neo Genesis"], ["charizard base sett", "charizard Base Set"], ["dark raichu team rockt", "dark raichu Team Rocket"],
        ["umbreon evolvng skies holo", "umbreon Evolving Skies holo"], ["mewtwo dragon frontier", "mewtwo Dragon Frontiers"], ["charizard stormfrnt", "charizard Stormfront"]]) assert.equal(tidyCardText(typed!).text, read);
    assert.deepEqual(tidyCardText("gengar fosil").notes, ["Read “fosil” as Fossil."]);
    for (const typed of ["mewtwo base set 2", "snorlax jungle", "psa 9 team rocket's meowth", "psa 9 team rockets meowth", "gengar holo first edition", "charizard near mint", "gyarados light play", "alakazam cosmos holo", "pikachu illustrator promo", "pikachu base", "dark charizard rocket 1st edition", "fosil"])
        assert.equal(tidyCardText(typed).text, typed);
});

test("picking a spelling keeps what was typed after the name", () => {
    assert.deepEqual(suggestCards("gengr fosil"), [{ label: "Gengar", detail: "Fossil", value: "Gengar Fossil" }]);
    assert.equal(suggestCards("charzard bas")[0]!.value, "Charizard bas");
});

test("suggestions as you type: nicknames, the Pokémon, then its well-known cards", () => {
    assert.deepEqual(suggestCards("moon")[0], { label: "Moonbreon", detail: "Umbreon VMAX 215/203 Evolving Skies", value: "Umbreon VMAX 215/203 Evolving Skies" });
    const cards = [{ name: "Charizard", number: "4/102", set: "Base Set" }];
    const found = suggestCards("chari", cards);
    assert.equal(found[0]!.value, "Charizard");
    assert.equal(found[1]!.value, "Charizard 4/102 Base Set");
    assert.deepEqual(suggestCards("c"), []);
    assert.equal(suggestCards("charzard")[0]!.value, "Charizard");
});

test("a gold star is read as the catalog's Star card, wherever the words are", () => {
    assert.equal(tidyCardText("gold star umbreon").text, "Umbreon Star");
    assert.equal(tidyCardText("Charizard gold star PSA 9").text, "Charizard Star PSA 9");
    assert.equal(tidyCardText("Mew ☆ Dragon Frontiers").text, "Mew Star Dragon Frontiers");
    assert.equal(tidyCardText("Rayquaza star gold star").text, "Rayquaza star");
    assert.equal(tidyCardText("gold star").text, "gold star");
    assert.equal(tidyCardText("Starmie base set").text, "Starmie base set");
});

test("well-known nicknames name their one card", () => {
    assert.equal(tidyCardText("bubble mew psa 10").text, "Mew ex 232/091 Paldean Fates psa 10");
    assert.equal(tidyCardText("van gogh pikachu").text, "Pikachu with Grey Felt Hat 085");
    assert.equal(tidyCardText("Latias & Latios alt art").text, "Latias & Latios GX 170/181 Team Up");
});
