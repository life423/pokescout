import assert from "node:assert/strict";
import { test } from "node:test";
import { conditionNote, mintWords } from "../shared/photo-grades.ts";

const said = (text: string, condition: string | null = "damaged") => conditionNote(text, condition, false);

test("a note about an ungraded card gives its condition where it gave a grade", () => {
    for (const [note, plain, condition] of [
        ["The crease limits both grade estimates to 3 or below.", "The crease limits its condition."],
        ["Visible creases limit estimated grades to 3 or below.", "Visible creases limit its condition."],
        ["These defects keep both grade estimates at or below 3.", "These defects limit its condition."],
        ["The crease caps grade estimates at 3 or below.", "The crease caps its condition."],
        ["A short crease limits both grades to 3 despite clean corners.", "A short crease limits its condition despite clean corners."],
        ["Edge wear makes this damaged; both grades are capped at 3 by the crease.", "Edge wear makes this damaged; its condition is limited by the crease."],
        ["If it is a crease, both grade estimates are capped at 3.", "If it is a crease, its condition is limited."],
        ["A short crease limits both grades. The back shows light wear.", "A short crease limits its condition. The back shows light wear."],
        ["Scratching and scuffing support estimates of PSA 2 and CGC 2.5.", "Scratching and scuffing support a damaged condition."],
        ["Chipping supports a grade below 3; the holo lines are unconfirmed.", "Chipping supports a damaged condition; the holo lines are unconfirmed."],
        ["The damage supports a grade of 1 from either company.", "The damage supports a damaged condition."],
        ["Exposed paper supports a grade of 1 from both PSA and CGC.", "Exposed paper supports a damaged condition."],
        ["Light wear, about PSA 8. No crease.", "Light wear. No crease.", "Near mint"],
        ["Estimated PSA 8, CGC 8.5 from these photos.", "A near mint condition from these photos.", "near-mint"],
        ["The PSA holder obscures fine corner wear.", "The holder obscures fine corner wear."],
        ["Light whitening. PSA would mark this down.", "Light whitening."],
        ["PSA would call it a 7/10.", "Near mint, from its photos.", "near-mint"],
    ] as [string, string, string?][]) assert.equal(said(note, condition), plain);
});

test("a saved pick's reason keeps its price and wear, not its grades", () => {
    for (const [reason, plain] of [
        ["Faint line on the back. Our photo grade is PSA 8, near mint, at $16.77 delivered.", "Faint line on the back. Its condition is near mint, at $16.77 delivered."],
        ["$9.62 less than another reviewed copy (our photo grade PSA 8, near mint, $25.98 delivered), with our photo grade PSA 7, near mint versus our photo grade PSA 8, near mint. White nicks.", "$9.62 less than another reviewed copy (near mint, $25.98 delivered). White nicks."],
        ["Our photo grade is higher (CGC 9 versus CGC 8.5), but lower for PSA (8 versus 9) for $80.00 more than another reviewed copy (our photo grade PSA 9, near mint, $100.00 delivered).", "Cleaner in its photos for $80.00 more than another reviewed copy (near mint, $100.00 delivered)."],
        ["Less visible edge wear at the same photo grade (8/10) for $5.00 more than another reviewed copy (our photo grade 8/10, near mint, $20.00 delivered).", "Less visible edge wear for $5.00 more than another reviewed copy (near mint, $20.00 delivered)."],
    ] as const) assert.equal(said(reason, "near-mint"), plain);
});

test("other numbers and plain words about wear stay as written", () => {
    for (const note of ["Front centering is the main limit at roughly 62/38 (photos 1, 5).", "Charizard 4/102 with 3 small nicks and a print line.", "A short crease sets the grade ceiling."])
        assert.equal(said(note), note);
    const note = "Estimated PSA 8.";
    assert.equal(conditionNote(note, "near-mint", true), note);
});

test("the closer look's result reads in condition words", () => {
    const words = (title: string, summary: string) => mintWords({ title, summary }, false);
    assert.deepEqual(words("It earned a 9", "Add the two skipped photos to go for a 9 or 10."), { title: "It's mint", summary: "Add the two skipped photos to see if it's mint." });
    assert.deepEqual(words("It stays at 8", "One spot is worn. That keeps it from a 9."), { title: "It stays near mint", summary: "One spot is worn. That keeps it from mint." });
    assert.equal(mintWords({ title: "It earned a 9", summary: "" }, true).title, "It earned a 9");
});
