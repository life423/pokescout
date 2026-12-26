import assert from "node:assert/strict";
import test from "node:test";
import { holderWarning, sellerHolderIssue } from "../../server/ebay/holder.ts";

test("minor marks, denials, general policies and other surfaces do not establish holder wear", () => {
    for (const note of ["Slab has light surface scratches", "Micro scratches on the holder", "Slab has no cracks, scratches or scuffs",
        "Scratch-free case", "The holder may have scratches", "Slab sleeve is scratched", "Scratches on the back of the card",
        "A deep scratch on the card inside the slab", "The display case is cracked", "Crack this slab and resubmit"]) {
        assert.equal(sellerHolderIssue([note]), undefined, note);
    }
});

test("holder warnings distinguish cosmetic and structural issues and cite the strongest source once", () => {
    const scuff = sellerHolderIssue(["Noticeable surface scuffs on the front of the slab and no cracks"]);
    assert.deepEqual(scuff, { kind: "scuff", side: "front" });
    assert.equal(holderWarning(scuff, { kind: "deep-scratch", side: "back", photoIndex: 3 }),
        "Photo 3 shows a deep scratch on the holder.", "the photo itself shows which side, and a reader can name the wrong one");
    assert.equal(holderWarning(scuff, { kind: "scuff", side: "unknown", photoIndex: 1 }),
        "Seller reports scuffs or scratches on the front of the holder.");
    assert.equal(sellerHolderIssue(["Holder has no cracks but a deep scratch obscures the card"])?.kind, "obscured");
    assert.equal(sellerHolderIssue(["Deep scratch on back of holder", "The slab has been opened"])?.kind, "structural");
});
