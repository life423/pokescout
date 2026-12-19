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
    assert.equal(correctPokemonWord("venasaur"), "Venusaur");
    for (const word of ["mewtwo", "fossil", "jungle", "evolving", "shadowless", "celebrations", "unlimited", "holo", "base", "mew"]) assert.equal(correctPokemonWord(word), null, word);
    assert.deepEqual(tidyCardText("lugia neo genesis"), { text: "lugia neo genesis", notes: [] });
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
