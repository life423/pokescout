import assert from "node:assert/strict";
import test from "node:test";
import { byProspect, expectedGain, fifthValue, prospect, rival, settled, whySettled, type Prospect, type Rival } from "../../server/search/grade-need.ts";
import { likelyWorth } from "../../server/search/likely-worth.ts";

const any = { condition: "any" as const }, nearMint = { condition: "near-mint" as const };
const copy = (title: string, dollars: number, criteria: Parameters<typeof prospect>[2] = any, condition = "Near mint or better") =>
    prospect({ title: `Pichu 12/111 Neo Genesis ${title}`, condition }, dollars * 100, criteria);
/** A copy the strong grade read, worth what an older card in that grade is on average. */
const graded = (dollars: number, grade: number): Rival => ({ cents: dollars * 100, level: grade >= 7 ? 3 : grade >= 6 ? 2 : grade >= 4 ? 1 : 0, worth: likelyWorth(grade, null, false), weight: 1 });
const cheapWorn = Array.from({ length: 6 }, (_, i) => graded(70 + i, 4));
const firstGrade = (grade: number, dollars: number, title = "", worn = true, criteria: Parameters<typeof prospect>[2] = any) => prospect({ title: `Pichu 12/111 Neo Genesis ${title}`, condition: "" }, dollars * 100, criteria,
    { conditionAssessment: { grade, findings: [{ area: "corners", detail: "Heavy wear.", photoIndices: [1], severity: worn ? "major" : "moderate" }] } } as Parameters<typeof prospect>[3]);

test("the seller's word is the most a copy could be, and eBay's own condition field never counts as a promise", () => {
    assert.deepEqual(["NM", "", "LP", "MP", "HP"].map(word => copy(word, 50).best), [3, 3, 2, 1, 0]);
    const most = ["", "LP", "MP", "HP"].map(word => copy(word, 50).most);
    assert.deepEqual(most, [...most].sort((a, b) => b - a));
    assert.equal(copy("NM", 50).most, copy("", 50).most, "saying near mint promises no more than saying nothing");
    assert.equal(copy("", 50).claimed, false);
    assert.equal(copy("NM", 50).claimed, true);
    assert.equal(copy("LP/NM", 50).claimed, false);
});

test("a dearer copy as good as five cheaper ones is still looked at while it could be worth more for its price", () => {
    // Two searches on December 26. A shopper bought the $86.13 Brock's Ninetales and the $29.42 Scyther. Both were left unopened
    // because cheaper graded copies were in the best condition their titles allowed.
    const ninetales = [42.05, 65.16, 65.54, 75, 78].map(price => graded(price, 4.5)), scyther = [15, 16.36, 19.51, 24, 26].map(price => graded(price, 4));
    assert.equal(settled(copy("LP", 86.13), ninetales), false);
    assert.equal(settled(copy("", 86.13), ninetales), false);
    assert.equal(settled(copy("", 29.42), scyther), false);
    assert.equal(settled(copy("LP", 29.42), scyther), false);
    assert.equal(settled(copy("", 86.13), [...ninetales, ...ninetales].map(other => ({ ...other, cents: 3000 }))), true, "not once five are worth more for their price than it could be");
});

test("damaged copies never push out a sound one, and matter only until five sound ones can be shown", () => {
    const read = (title: string, grade: number, severity: "major" | "moderate" = "moderate") => rival({ id: "1", title, condition: "" }, { strongGrade: true, conditionAssessment: { grade, cgcGrade: grade, summary: "Seen.",
        condition: grade >= 4 ? "moderately-played" : grade >= 3 ? "heavily-played" : "damaged", findings: [{ area: "back", severity, detail: "Back worn.", photoIndices: [2] }] } } as unknown as Parameters<typeof rival>[1], 1000, any);
    assert.deepEqual([read("Pichu", 2), read("Pichu DMG", 4), read("Pichu", 4, "major")].map(({ worth, level }) => [worth, level]), [[null, null], [null, null], [null, null]]);
    assert.ok(read("Pichu", 4).worth! > read("Pichu", 3).worth!);
    assert.equal(settled(copy("", 90), Array.from({ length: 8 }, () => read("Pichu", 2))), false);
    assert.equal(settled(copy("DMG", 1), cheapWorn), true, "however little it costs");
    assert.equal(settled(copy("DMG", 1), cheapWorn.slice(0, 4)), false);
});

test("a clean copy matters at any price until a clean one costs no more", () => {
    assert.equal(settled(copy("NM", 225), cheapWorn), false);
    assert.equal(settled(copy("NM", 225), [...cheapWorn, graded(200, 8)]), true);
    assert.equal(settled(copy("NM", 225), [...cheapWorn, graded(240, 8)]), false, "a dearer one settles nothing");
});

test("a low first grade limits what an unlabelled copy could be worth, and never what one sold as near mint could", () => {
    assert.deepEqual([3, 4, 5, 7].map(grade => firstGrade(grade, 60).best), [1, 1, 3, 3]);
    assert.equal(firstGrade(3, 60, "NM").best, 3);
    // One low first grade in twenty is wrong, so without major wear it only sets the order.
    assert.deepEqual([1, 2, 3, 4].map(grade => firstGrade(grade, 60, "", false).best), [3, 3, 3, 3]);
    assert.ok(firstGrade(3, 60, "", false).likely < firstGrade(6, 60, "", false).likely);
    assert.equal(settled(firstGrade(3, 130), cheapWorn), true);
    assert.equal(settled(firstGrade(5, 130), cheapWorn), false);
    assert.equal(settled(firstGrade(3, 130, "", false), cheapWorn), false);
    assert.equal(settled(firstGrade(3, 60), cheapWorn), false, "a cheaper one always matters");
    assert.equal(settled(firstGrade(3, 130), cheapWorn.slice(0, 4)), false, "still graded when fewer than five can be shown");
});

test("one photo proves a heavily played copy at best, and a crease in the title a played one", () => {
    const one = prospect({ title: "Pichu 12/111 NM", condition: "", images: ["https://i.ebayimg.com/images/g/one/s-l1600.jpg"] }, 5000, any);
    assert.deepEqual([one.best, one.most], [0, copy("HP", 50).most]);
    assert.equal(copy("small crease", 50).best, 1);
});

test("a copy whose full check looked better than played matters while every graded copy as good costs more", () => {
    // Lugia 9/111, December 24: a $390 copy with a first grade of 6 got no delivered price, and the best deal was a 6 at $487.
    const lugia = prospect({ title: "Lugia 9/111 Neo Genesis Holo", condition: "" }, 39_000, any, { conditionAssessment: { grade: 6 } } as Parameters<typeof prospect>[3]);
    // So cheap that nothing at $390 could be worth more for its price.
    const played = [50, 55, 60, 65, 70].map(price => graded(price, 4));
    assert.equal(settled(lugia, [...played, graded(487, 8)]), false, "the best clean copy costs more and may be no better");
    assert.equal(settled(lugia, [...played, graded(380, 8)]), true, "one as good costs less");
});

test("no copy is settled until five can be shown", () => {
    assert.equal(settled(copy("", 500), cheapWorn.slice(0, 4)), false);
    assert.equal(settled(copy("", 500), cheapWorn.slice(0, 4), false), true, "unless it could only fill up the picks");
    assert.equal(settled(copy("HP", 10), cheapWorn), false, "even a heavily played one can be the best deal at its price");
    const unshown = cheapWorn.map(other => ({ ...other, worth: null, level: null }));
    assert.equal(settled(copy("", 500), unshown), false, "copies that can't be shown settle nothing");
});

test("a played copy still matters while a pick costs far more for the same condition", () => {
    // Vaporeon 12/64: one cheap played copy, two dear ones and two clean ones filled the picks while cheaper played copies waited.
    const found = [graded(10.78, 4), graded(34.99, 4), graded(47.69, 4), graded(50, 6), graded(53.86, 8)];
    for (const title of ["HP", "MP", ""]) assert.equal(settled(copy(title, 17.99), found), false, title || "unlabelled");
    assert.equal(settled(copy("HP", 17.99), [10.78, 11, 11.5, 12, 12.5].map(price => graded(price, 4))), true);
});

test("a copy its seller's words keep out of the search is left alone from the start", () => {
    assert.equal(whySettled(copy("MP", 10, nearMint), []), "ruled-out");
    assert.equal(copy("creased", 10, nearMint).ruledOut, true);
    assert.equal(copy("creased", 10, { condition: "lightly-played-or-better" }).ruledOut, true);
    assert.equal(copy("creased", 10).ruledOut, undefined);
});

test("in a search for one condition, the cheapest five that fit settle the rest", () => {
    const fits = (dollars: number): Rival => ({ cents: dollars * 100, worth: 1, level: 3, weight: 1 }), five = [20, 21, 22, 23, 24].map(fits);
    assert.equal(settled(copy("", 23, nearMint), five), false);
    assert.equal(settled(copy("", 25, nearMint), five), true);
    assert.equal(settled(copy("NM", 25, nearMint), five), true);
});

test("copies are graded by what they are probably worth for the money", () => {
    const order = (criteria: typeof any | typeof nearMint) => [copy("", 50, criteria), copy("NM", 60, criteria), copy("NM", 200, criteria), copy("HP", 40, criteria)]
        .sort((a, b) => byProspect(a, b, criteria)).map(row => row.cents / 100);
    assert.deepEqual(order(any), [60, 50, 40, 200]);
    assert.deepEqual(order(nearMint).slice(0, 3), [60, 200, 50]);
});

test("the copy most likely to improve the five comes before a cheaper one that is probably worn", () => {
    // Brock's Ninetales 3/132, December 26: an $80 copy with a first grade of 6 waited behind worn ones at half its price.
    const fifth = fifthValue([42.05, 49.72, 65.54, 66.03, 75].map(price => graded(price, 5))), gain = (row: Prospect) => expectedGain(row, fifth);
    assert.ok(gain(firstGrade(6, 85, "", false)) > gain(firstGrade(2, 45, "", false)));
    assert.ok(gain(firstGrade(6, 85, "", false)) > gain(firstGrade(6, 95, "", false)));
    const bar = 0.5 / 7500;
    assert.ok(expectedGain(firstGrade(6, 85, "", false), fifth, bar) > gain(firstGrade(6, 85, "", false)), "it may also be the best clean copy");
    assert.equal(expectedGain(firstGrade(6, 45, "MP", false), fifth, bar), gain(firstGrade(6, 45, "MP", false)), "one its seller calls played can't");
    assert.equal(gain(copy("DMG", 1)), 0, "a damaged copy never improves them");
    assert.equal(fifthValue(cheapWorn.slice(0, 4)), 0, "while there are fewer than five, any sound copy does");
});

test("a first grade that counted the printed e-Reader logo as damage doesn't write the copy off", () => {
    // Mewtwo 20/165, December 25: lightly to moderately played by eye, first grade 3, never graded again.
    const best = (set: string, detail: string, severity = "major") => prospect({ title: "Mewtwo 20/165", condition: "" }, 43_880, { condition: "any", set },
        { conditionAssessment: { grade: 3, findings: [{ area: "front", detail, photoIndices: [1], severity }] } } as Parameters<typeof prospect>[3]).best;
    const logo = "Front is visible; prominent dark oval/loop marking at lower-left border and extensive holo scratching.";
    assert.equal(best("Expedition Base Set", logo), 3);
    assert.equal(best("Neo Destiny", logo), 1, "a set without the logo");
    assert.equal(best("Expedition Base Set", "Heavy whitening at the lower-left corner; curved crease at the top"), 1);
    assert.equal(best("Expedition Base Set", logo, "minor"), 3, "no major wear, so the low grade writes nothing off");
});
