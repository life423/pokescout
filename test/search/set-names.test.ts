import test from "node:test";
import assert from "node:assert/strict";
import { catalogSetName, namesAnotherExpansion, sellerSetName } from "../../shared/sets.ts";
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
