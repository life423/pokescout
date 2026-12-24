import test from "node:test";
import assert from "node:assert/strict";
import { catalogSetName, knownExpansionName, namesAnotherExpansion, observedSetName, sellerSetName, setSearchNames } from "../../shared/sets.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { conflicts, same } from "../../server/search/identity-values.ts";

test("seller set codes, era names and base-set aliases identify whole expansions", () => {
    for (const [written, set] of [
        ["Swsh08: Fusion Strike", "Fusion Strike"], ["Sword & Shield—Fusion Strike", "Fusion Strike"],
        ["SWSH03: Darkness Ablaze", "Darkness Ablaze"], ["SM Base Set", "Sun & Moon"], ["SM Base", "Sun & Moon Base Set"],
        ["XY - Evolutions", "Evolutions"], ["Platinum Supreme Victors", "Supreme Victors"],
        ["SM03", "Burning Shadows"], ["SM10: Unbroken Bonds", "Unbroken Bonds"], ["SM9", "Team Up"],
        ["Unseen Forces", "EX Unseen Forces"], ["WoTC Promo", "Wizards Black Star Promos"],
    ]) assert.ok(same("set", written, set), written);
    for (const [wrong, wanted] of [
        ["SWSH02: Rebel Clash", "Fusion Strike"], ["SWSH02: Fusion Strike", "Fusion Strike"],
        ["Platinum", "Supreme Victors"], ["SM9", "Burning Shadows"], ["SM03: Team Up", "Team Up"], ["SM Base Set", "Base Set"], ["Base Set", "SM Base Set"], ["Sun & Moon", "Team Up"],
        ["Black Star Promo", "Wizards Black Star Promos"], ["XY Black Star Promos", "Wizards Black Star Promos"],
        ["Dragon (World Championships)", "EX Dragon"], ["Fusion Strike (Prerelease)", "Fusion Strike"],
    ]) assert.ok(conflicts("set", wrong, wanted), wrong);
});

test("graded searches use the set name sellers write and map it back to the catalog name", () => {
    assert.equal(sellerSetName("Expedition Base Set"), "Expedition");
    assert.equal(sellerSetName("Base Set"), "Base Set", "Base Set has its own query");
    assert.equal(sellerSetName("Neo Genesis"), "Neo Genesis");
    for (const written of ["Dragon", "EX Dragon"]) assert.equal(sellerSetName(written), "Dragon");
    for (const written of ["Expedition", "EXPEDITION", "Pokemon Expedition"]) assert.equal(catalogSetName(written), "Expedition Base Set");
    assert.equal(catalogSetName("2002 Expedition"), "2002 Expedition", "only a whole set name is mapped");
    assert.equal(catalogSetName("Aquapolis"), "Aquapolis");
});

test("a symbol note counts against a set only when it names a different one", () => {
    for (const [note, set] of [["Jungle flower symbol", "Fossil"], ["Fossil claw; Jungle flower", "Fossil"], ["Base Set 2 symbol", "Base Set"], ["Dragon Frontiers symbol", "EX Dragon"], ["Celebrations mark", "Base Set"]] as const)
        assert.equal(namesAnotherExpansion(note, set), true, note);
    for (const [note, set] of [["Fossil claw", "Fossil"], ["A flower symbol", "Fossil"], ["Fossil symbol, not Jungle", "Fossil"], ["Expedition symbol", "Expedition Base Set"], ["Dragon symbol", "EX Dragon"],
        ["Sun & Moon: Team Up symbol", "Team Up"], ["Celebrations symbol", "Celebrations: Classic Collection"], ["Silver Tempest symbol", "Silver Tempest Trainer Gallery"]] as const)
        assert.equal(namesAnotherExpansion(note, set), false, note);
});

test("a catalog's artwork label is not part of the card's printed name", () => {
    for (const [filed, printed] of [["Sylveon EX (Full Art)", "Sylveon EX"], ["Glaceon V (Alternate Full Art)", "Glaceon V"], ["Umbreon VMAX (Alternate Art Secret)", "Umbreon VMAX"]] as const) {
        assert.equal(parseCardSearch({ name: filed, number: "72/83" }).name, printed);
        assert.equal(parseCardSearch({ name: filed }).name, filed, "without a number the label is the only sign of which printing");
        assert.ok(same("name", printed, filed));
    }
    for (const [filed, printed] of [["Pikachu (Prerelease)", "Pikachu"], ["Sylveon EX (Full Art)", "Sylveon"], ["Dark Raichu (Secret)", "Raichu"]] as const) assert.ok(conflicts("name", printed, filed), filed);
});

test("the catalog's names agree with what the card and its seller say", () => {
    for (const [filed, seen] of [["XY - Fates Collide", "Fates Collide"], ["SV03: Obsidian Flames", "Obsidian Flames"], ["SV: Paldean Fates", "Paldean Fates"], ["SV: Scarlet & Violet 151", "151"],
        ["ME01: Mega Evolution", "Mega Evolution"], ["ME: 30th Celebration", "30th Celebration"], ["SM - Team Up", "Team Up"], ["SV10: Destined Rivals", "Scarlet & Violet Destined Rivals"],
        ["Generations: Radiant Collection", "Radiant Collection"], ["Generations: Radiant Collection", "Generations"], ["Crown Zenith: Galarian Gallery", "Crown Zenith"], ["SWSH12: Silver Tempest Trainer Gallery", "Silver Tempest"],
        ["SM Promos", "SM Black Star Promos"], ["SM Promos", "Black Star Promo"], ["SM Promos", "Promo"], ["SM Promos", "Sm"], ["XY Promos", "XY"], ["SWSH: Sword & Shield Promo Cards", "SWSH Black Star Promos"]] as const) {
        assert.ok(same("set", seen, filed), `${seen} / ${filed}`);
        assert.ok(!conflicts("set", filed, seen), `${filed} / ${seen}`);
    }
    for (const [filed, seen] of [["XY - Fates Collide", "Steam Siege"], ["SV03: Obsidian Flames", "SV04 Obsidian Flames"], ["Generations: Radiant Collection", "Legendary Treasures: Radiant Collection"],
        ["Generations: Radiant Collection", "Evolutions"], ["SWSH12: Silver Tempest Trainer Gallery", "Lost Origin"], ["SM Promos", "SWSH Black Star Promos"], ["SM Promos", "Wizards Black Star Promos"],
        ["Celebrations: Classic Collection", "Celebrations"], ["ME: 30th Celebration", "30th Celebration: Classic Collection"], ["SV: Scarlet & Violet Promo Cards", "Black Star Promo"], ["Fates Collide", "Promo"], ["SM Promos", "SWSH"], ["SM - Team Up", "SM Black Star Promos"]] as const)
        assert.ok(conflicts("set", filed, seen), `${filed} / ${seen}`);
});

test("a set's own short code is that set, and only where a set is named", () => {
    for (const [written, set] of [["OBF", "Obsidian Flames"], ["OBF EN", "SV03: Obsidian Flames"], ["Obsidian Flames (OBF)", "Obsidian Flames"], ["MEW", "151"], ["MEW (151)", "151"], ["MEW EN-151", "SV: Scarlet & Violet 151"],
        ["Scarlet & Violet 151 (MEW)", "Scarlet & Violet 151"], ["TR", "Team Rocket"], ["G2", "Gym Challenge"], ["SVI", "SV01: Scarlet & Violet Base Set"], ["LOR", "Lost Origin Trainer Gallery"]] as const) {
        assert.ok(same("set", written, set), `${written} / ${set}`);
        assert.ok(same("set", set, written), `${set} / ${written}`);
    }
    for (const [written, set] of [["OBF", "Paldea Evolved"], ["OBF (Paldea Evolved)", "Obsidian Flames"], ["OBF (Paldea Evolved)", "Paldea Evolved"], ["MEW", "Obsidian Flames"], ["TR", "Team Rocket Returns"], ["G2", "Gym Heroes"],
        ["Mew", "SV Promos"], ["EVO", "Prismatic Evolutions"], ["CEL", "Celebrations: Classic Collection"]] as const) assert.ok(conflicts("set", written, set), `${written} / ${set}`);
    // Someone typing a card's name is not naming a set.
    assert.equal(knownExpansionName("Mew"), undefined);
    assert.deepEqual(setSearchNames("Mew"), ["mew"]);
    assert.equal(observedSetName("MEW EN"), "151");
});

test("a grading label's set is the card's set", () => {
    for (const [label, set] of [["2000 POKEMON ROCKET", "Team Rocket"], ["Pokemon Rocket 1st Edition", "Team Rocket"], ["1999 POKEMON FOSSIL", "Fossil"], ["2000 Pokemon Neo Genesis 1st Edition", "Neo Genesis"],
        ["2000 POKEMON GAME BASE II", "Base Set 2"], ["2002 Pokemon Expedition", "Expedition Base Set"], ["2004 POKEMON EX TEAM ROCKET RETURNS", "Team Rocket Returns"], ["2004 POKEMON EX FIRE RED & LEAF GREEN", "FireRed & LeafGreen"],
        ["2003 Pokemon EX Dragon", "Dragon"], ["2009 POKEMON PLATINUM ARCEUS", "Arceus"], ["2013 POKEMON BLACK & WHITE PLASMA STORM", "Plasma Storm"], ["2014 POKEMON XY FURIOUS FISTS", "Furious Fists"],
        ["2023 POKEMON MEW EN-151", "Scarlet & Violet 151"], ["2023 POKEMON OBF EN-OBSIDIAN FLAMES", "SV03: Obsidian Flames"]] as const) {
        assert.ok(same("set", label, set), `${label} / ${set}`);
        assert.ok(!conflicts("set", set, label), `${set} / ${label}`);
    }
    for (const [label, set] of [["2004 POKEMON EX TEAM ROCKET RETURNS", "Team Rocket"], ["2000 POKEMON ROCKET", "Team Rocket Returns"], ["1997 POKEMON JAPANESE ROCKET", "Team Rocket"], ["2000 POKEMON GYM HEROES", "Gym Challenge"],
        ["2021 POKEMON CELEBRATIONS CLASSIC COLLECTION", "Celebrations"], ["2016 POKEMON XY EVOLUTIONS", "Base Set"], ["2021 POKEMON BASE SET", "Base Set"], ["2000 POKEMON GAME BASE II", "Base Set"]] as const)
        assert.ok(conflicts("set", label, set), `${label} / ${set}`);
});
