import test from "node:test";
import assert from "node:assert/strict";
import { catalogSetName, sellerSetName } from "../../shared/sets.ts";

test("graded searches use the set name sellers write and map it back to the catalog name", () => {
    assert.equal(sellerSetName("Expedition Base Set"), "Expedition");
    assert.equal(sellerSetName("Base Set"), "Base Set", "Base Set has its own query");
    assert.equal(sellerSetName("Neo Genesis"), "Neo Genesis");
    for (const written of ["Expedition", "EXPEDITION", "Pokemon Expedition"]) assert.equal(catalogSetName(written), "Expedition Base Set");
    assert.equal(catalogSetName("2002 Expedition"), "2002 Expedition", "only a whole set name is mapped");
    assert.equal(catalogSetName("Aquapolis"), "Aquapolis");
});
