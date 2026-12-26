import assert from "node:assert/strict";
import test from "node:test";
import { isExpansionName, isModernSet, sellerSetName, setKey, setsAgree } from "../../shared/sets.ts";
import { conflicts } from "../../server/search/identity-values.ts";

test("a set matches however sellers write it, and never another set", () => {
    // Charizard 6/165, December 25: sellers who wrote "Expedition" were taken to sell another set, so 90 of 110 copies were ruled out.
    for (const [written, catalog] of [["Expedition", "Expedition Base Set"], ["E-Card Expedition", "Expedition Base Set"], ["EX Deoxys", "Deoxys"], ["EX Ruby and Sapphire", "Ruby & Sapphire"],
        ["EX Fire Red & Leaf Green", "FireRed & LeafGreen"], ["EX Team Rocket Returns", "Team Rocket Returns"], ["Diamond & Pearl Stormfront", "Stormfront"], ["Black & White Base Set", "Black & White"],
        ["HGSS Undaunted", "Undaunted"], ["Neo Genesis 1st Edition", "Neo Genesis"], ["Rocket", "Team Rocket"], ["Pokemon Jungle Set", "Jungle"]] as const) {
        assert.equal(setsAgree(written, catalog), true, `${written}, ${catalog}`);
        assert.equal(conflicts("set", written, catalog), false, `${written}, ${catalog}`);
    }
    for (const [written, catalog] of [["Base Set", "Expedition Base Set"], ["Base Set", "Black & White"], ["Base Set 2", "Base Set"], ["Team Rocket", "Team Rocket Returns"], ["Neo Destiny", "Neo Genesis"],
        ["EX Dragon", "Dragon Frontiers"], ["Black & White", "Plasma Storm"], ["Aquapolis", "Expedition Base Set"], ["Platinum", "Arceus"]] as const)
        assert.equal(conflicts("set", written, catalog), true, `${written}, ${catalog}`);
    assert.equal(isExpansionName("Deoxys"), false, "alone it is a card");
});

test("a set typed with its era in front is that set in the catalog and in the eBay query", () => {
    // Milotic ex 96/106, December 25: "EX Emerald" matched no catalog set, so the search stopped before it began.
    for (const [written, catalog] of [["EX Emerald", "Emerald"], ["EX Team Rocket Returns", "Team Rocket Returns"], ["EX Ruby and Sapphire", "Ruby & Sapphire"], ["Diamond & Pearl Stormfront", "Stormfront"],
        ["DP Majestic Dawn", "Majestic Dawn"], ["Platinum Arceus", "Arceus"], ["HGSS Undaunted", "Undaunted"], ["BW Plasma Storm", "Plasma Storm"], ["Black & White Base Set", "Black & White"]] as const) {
        assert.equal(setKey(written), setKey(catalog), written);
        assert.equal(sellerSetName(written), catalog, "a word sellers leave out would hide their listings");
    }
    assert.notEqual(setKey("EX Dragon Frontiers"), setKey("EX Dragon"));
    assert.notEqual(setKey("Platinum"), setKey("Platinum Arceus"));
});

test("sets from the XY era on are modern, however the catalog writes them", () => {
    for (const set of ["SWSH07: Evolving Skies", "SM - Team Up", "XY - Evolutions", "SV: Scarlet & Violet 151", "ME: 30th Celebration", "Champion's Path", "Celebrations: Classic Collection", "Surging Sparks", "SM Base Set",
        "Hidden Fates: Shiny Vault", "Generations: Radiant Collection", "Shining Fates: Shiny Vault", "Pokemon GO", "Pokémon GO", "McDonald's Promos 2019", "McDonald's 25th Anniversary Promos",
        "SV: Scarlet & Violet Promo Cards", "ME: Mega Evolution Promo", "SVP Black Star Promos", "SVP EN Promo", "MEP Black Star Promos", "SM Promos", "SWSH: Sword & Shield Promo Cards", "XY Promos", "Sword & Shield Promo"]) assert.equal(isModernSet(set), true, set);
    for (const set of ["Base Set", "Team Rocket", "EX Dragon", "Expedition", "Legendary Collection", "Black & White", "Some New Set", "Legendary Treasures: Radiant Collection", "McDonald's Promos 2012", "McDonald's Promos", "Black and White Promos", "HGSS Promos", "Nintendo Promos", "WoTC Promo"]) assert.equal(isModernSet(set), false, set);
});
