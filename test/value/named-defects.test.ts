import assert from "node:assert/strict";
import test from "node:test";
import { namedDefects } from "../../server/value/named-defects.ts";

const names = (text: string, card: string[] = []) => namedDefects(text, card).map(item => item.defect);

test("each kind of defect is told apart", () => {
    const cases: Record<string, string[]> = {
        "Pidgey 57/102 creased": ["crease"], "corner is bent": ["bend"], "tiny ding, dents on back": ["dent"], "holo scratching": ["scratches"], "some scuffing": ["scuffs"],
        "edge whitening": ["whitening"], "edgewear": ["edge wear"], "chipping along the top": ["edge wear"], "soft corners": ["corner wear"], "surface wear": ["surface wear"],
        "stained": ["stain"], "water-damaged": ["water damage"], "peeling": ["peeling"], "small tear": ["tear"], "sharpie on front": ["writing"], "ink on back": ["writing"], "insufficient ink error": [], "ink swirl": [], "missing a small piece": ["missing piece"],
        "sun faded": ["fading"], "sticker residue": ["residue"], "crease, whitening and a dent": ["crease", "dent", "whitening"],
    };
    for (const [text, expected] of Object.entries(cases)) assert.deepEqual(names(text), expected, text);
});

test("the seller's exact words are kept", () => {
    assert.deepEqual(namedDefects("LP, very light scratches & Small Crease"), [{ defect: "crease", words: "Small Crease" }, { defect: "scratches", words: "very light scratches" }]);
});

test("denied, possible and general remarks aren't defects of the copy", () => {
    for (const text of ["no creases", "No creases, dents or whitening", "no bends/creases/tears", "crease-free", "without any visible scratches", "w/o scratches", "zero whitening", "not bent",
        "do not bend", "Card may have light scratches or whitening", "never creased", "free from stains",
        "Cards in played condition can have corner wear, creases or whitening", "Graded cases may come chipped and scratched", "Buyers should expect dings", "Inspect corners, whitening and scratches",
        "normal wear and tear"]) assert.deepEqual(names(text), [], text);
});

test("a denial ends where a new remark starts", () => {
    assert.deepEqual(names("No creases. Whitening on the back"), ["whitening"]);
    assert.deepEqual(names("No creases, whitening on the back"), ["whitening"]);
    assert.deepEqual(names("no creases or dents on the back"), []);
    assert.deepEqual(names("no dents but one crease"), ["crease"]);
    assert.deepEqual(names("Cards may have scratches. This one has a crease"), ["crease"]);
});

test("the holder, an opened pack and the card's own name say nothing", () => {
    for (const text of ["scratched case", "scratches on the top loader", "fresh pack rip", "pack fresh ripped"]) assert.deepEqual(names(text), [], text);
    assert.deepEqual(names("Misty's Tears 118/132", ["Misty's Tears"]), []);
    assert.deepEqual(names("Misty's Tears 118/132 small tear", ["Misty's Tears"]), ["tear"]);
});
