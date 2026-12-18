import test from "node:test";
import assert from "node:assert/strict";
import { typedSlab } from "../../shared/card-search.ts";

test("a grade typed in the search text shows a graded search before the AI has read it", () => {
    assert.deepEqual(typedSlab("Charizard base set PSA 9"), { grader: "PSA", grade: "9" });
    assert.deepEqual(typedSlab("lugia neo genesis psa 8"), { grader: "PSA", grade: "8" });
    assert.deepEqual(typedSlab("Expedition Charizard beckett 9.5"), { grader: "BGS", grade: "9.5" });
    assert.deepEqual(typedSlab("Blastoise CGC 10"), { grader: "CGC", grade: "10" });
    assert.deepEqual(typedSlab("Venusaur PSA Mint 9"), { grader: "PSA", grade: "9" });
    assert.equal(typedSlab("Charizard 4/102 holo"), null);
    assert.equal(typedSlab("Mewtwo PSA 9.5"), null, "PSA has no 9.5");
    assert.equal(typedSlab("Pikachu PSA 11"), null);
    assert.equal(typedSlab("Charizard PSA"), null, "a grader without a grade isn't enough");
});
