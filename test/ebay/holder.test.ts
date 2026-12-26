import assert from "node:assert/strict";
import test from "node:test";
import { badCase, caseWarning, sellerHolderIssue } from "../../server/ebay/holder.ts";

test("denials, general policies and other surfaces do not establish case wear", () => {
    for (const note of ["Slab has no cracks, scratches or scuffs", "Scratch-free case", "Scratch free slab", "Slab is free of scratches",
        "The holder may have scratches", "Slab sleeve is scratched", "Scratches on the back of the card", "PSA 9 slab, not scratched",
        "A deep scratch on the card inside the slab", "The display case is cracked", "Crack this slab and resubmit",
        "Pikachu Cracked Ice Holo PSA 9 slab", "Cracked Ice Pikachu PSA 9 case fresh"]) {
        assert.equal(sellerHolderIssue([note]), undefined, note);
    }
});

test("a seller's own words sort a case into light, heavy or cracked", () => {
    for (const [kind, notes] of Object.entries({
        light: ["Slab has light surface scratches", "Micro scratches on the holder", "Charizard PSA 9 *scratched case*", "PSA 8 Blastoise scuffed slab", "Holder has some scuffs",
            "Pikachu (scratch On Front Of Case Not On Card)PSA 10", "Case is scratched not the card", "Tyranitar #3 PSA 8 Slab Corner Scratch", "Umbreon Holo psa 3 - Slab Scratching",
            "Front of the slab has a small scratch on the surface; not a crack into the slab."],
        heavy: ["Heavily scratched case", "Case is badly scratched", "Deep scratch on the slab", "Holder has no cracks but a scratch obscures the card", "Large scuff on slab",
            "PSA case has significant scratches and damage", "Both sides of the slab have fairly significant scratching"],
        cracked: ["Charizard PSA 9 cracked case", "PSA 7 Venusaur CRACKED SLAB", "The holder has a crack.", "Slab is chipped in the corner", "PSA 9 damaged case", "Case damage, see photos", "The slab has been opened",
            "Venusaur PSA 9 MINT Psa case crack on left. Check photo", "Sunkern PSA 10 *Chipped Case*", "2003 Gardevoir PSA 9 - 2x Swirl - Cracked Slab"],
    })) for (const note of notes) assert.equal(sellerHolderIssue([note])?.kind, kind, note);
    assert.deepEqual(["light", "heavy", "cracked"].map(kind => badCase({ kind: kind as "light", side: "unknown" })), [false, true, true]);
});

test("the worst disclosure wins and a warning names who saw the mark", () => {
    assert.equal(sellerHolderIssue(["Deep scratch on back of holder", "The slab has been opened"])?.kind, "cracked");
    const front = sellerHolderIssue(["Noticeable surface scuffs on the front of the slab and no cracks"])!;
    assert.deepEqual(front, { kind: "light", side: "front" });
    assert.equal(caseWarning(front), "Seller reports scratches on the front of the case.");
    assert.equal(caseWarning({ kind: "light", side: "back", photoIndex: 3 }), "Photo 3 shows light scratches on the case.",
        "the photo itself shows which side, and a reader can name the wrong one");
    assert.equal(caseWarning({ kind: "cracked", side: "unknown", photoIndex: 2 }), "Photo 2 shows damage to the case.");
});
