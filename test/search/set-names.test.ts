import test from "node:test";
import assert from "node:assert/strict";
import { catalogSetName, sellerSetName } from "../../shared/sets.ts";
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
