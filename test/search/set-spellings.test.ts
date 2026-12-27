import assert from "node:assert/strict";
import test from "node:test";
import { isExpansionName, isModernSet, promoNumber, sellerSetName, setKey, setsAgree, titleNamesPromo } from "../../shared/sets.ts";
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
        "Hidden Fates: Shiny Vault", "Generations: Radiant Collection", "Shining Fates: Shiny Vault", "Pokemon GO", "Pokémon GO", "151", "McDonald's Promos 2019", "McDonald's 25th Anniversary Promos",
        "SV: Scarlet & Violet Promo Cards", "ME: Mega Evolution Promo", "SVP Black Star Promos", "SVP EN Promo", "MEP Black Star Promos", "SM Promos", "SWSH: Sword & Shield Promo Cards", "XY Promos", "Sword & Shield Promo"]) assert.equal(isModernSet(set), true, set);
    for (const set of ["Base Set", "Team Rocket", "EX Dragon", "Expedition", "Legendary Collection", "Black & White", "Some New Set", "Legendary Treasures: Radiant Collection", "McDonald's Promos 2012", "McDonald's Promos", "Black and White Promos", "HGSS Promos", "Nintendo Promos", "WoTC Promo"]) assert.equal(isModernSet(set), false, set);
});

test("a title that names the SVP promos as a whole does, whichever part of it was read as the set", () => {
    // Mew ex 053, December 26: ten right copies were ruled out for a set read as "Black Star Promo", "Scarlet & Violet" or "SVP-053".
    const set = "Scarlet & Violet Promo Cards";
    for (const [title, part] of [["Mew ex SVP 053 Black Star Promo Full Art NM", "Black Star Promo"], ["Mew ex 053 Promo Holo SV Scarlet & Violet Card", "Scarlet & Violet"],
        ["Mew ex Holofoil[SVP-053 LP", "SVP-053"], ["Mew ex 053 SV: Scarlet & Violet Promo Cards Promo Holofoil", "Promo Cards"]] as const) {
        assert.equal(conflicts("set", part, set), true, "that part alone settles nothing");
        assert.equal(titleNamesPromo(title, part, set), true, title);
    }
    for (const [title, part, wanted] of [["Mew ex 053 Black Star Promo Holo", "Black Star Promo", set], ["Mew ex 053 Scarlet & Violet", "Scarlet & Violet", set], ["Mew SVP Promo", "Wizards Promo", set],
        ["Mew ex SVP 053 Promo Paldean Fates", "Paldean Fates", set], ["Mew ex SVP 053 Promo Scarlet & Violet 151", "Scarlet & Violet 151", set], ["Mew ex SVP 053 Promo", "Promo", "Scarlet & Violet 151"], ["Lucario MEP 053 Promo", "Promo", set]] as const)
        assert.equal(titleNamesPromo(title, part, wanted), false, title);
});

test("the mark printed beside a promo's number is part of the number only in a search for another set", () => {
    // Mew ex 053, December 26: six right copies were ruled out because their number was read as "SVP EN 053".
    const set = "Scarlet & Violet Promo Cards";
    for (const read of ["SVP EN 053", "SVP 053", "053 SVP EN", "SVP-053", "SVP053", "G SVP EN 053", "053/SVP EN", "053"]) assert.equal(promoNumber(read, set), "053", read);
    for (const read of ["053/198", "SVP EN 053/198", "SWSH053", "MEP EN 053"]) assert.equal(promoNumber(read, set), read);
    assert.equal(promoNumber("SVP EN 027", "Wizards Black Star Promos"), "SVP EN 027");
});

test("a year beside the set's name doesn't make it another set", () => {
    // Brock's Ninetales 3/132, December 26: the final check dropped a copy because its seller filled in "2000 Gym Challenge".
    for (const written of ["2000 Gym Challenge", "Gym Challenge 2000", "2000 Pokemon Gym Challenge"]) assert.equal(setsAgree(written, "Gym Challenge"), true, written);
    assert.equal(setsAgree("1999 Base Set", "Base Set"), true);
    assert.equal(setsAgree("2000 Gym Heroes", "Gym Challenge"), false);
    assert.equal(setsAgree("2021 Base Set", "Base Set"), false, "a reprint");
    assert.equal(setsAgree("McDonald's Collection 2011", "McDonald's Collection 2012"), false);
});
