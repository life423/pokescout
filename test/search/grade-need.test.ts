import assert from "node:assert/strict";
import test from "node:test";
import { byProspect, DRY_STREAK, missed, prospect, rival, settled, type Rival } from "../../server/search/grade-need.ts";

const any = { condition: "any" as const }, nearMint = { condition: "near-mint" as const };
const copy = (title: string, dollars: number, criteria: Parameters<typeof prospect>[2] = any, condition = "Near mint or better") =>
    prospect({ title: `Pichu 12/111 Neo Genesis ${title}`, condition }, dollars * 100, criteria);
const graded = (dollars: number, level: Rival["level"]): Rival => ({ cents: dollars * 100, level, weight: 1 });
const cheapWorn = Array.from({ length: 6 }, (_, i) => graded(70 + i, 1));

test("a title sets how good a copy could be, and eBay's own condition field never counts as a promise", () => {
    assert.deepEqual(["NM", "", "LP", "MP", "HP", "Damaged"].map(word => copy(word, 50).best), [3, 2, 2, 2, 1, 0]);
    assert.equal(copy("", 50).claimed, false);
    assert.equal(copy("NM", 50).claimed, true);
    assert.equal(copy("LP/NM", 50).claimed, false);
    assert.equal(copy("Damaged", 50).lastResort, true);
});

test("a clean copy matters at any price until a clean one costs no more", () => {
    assert.equal(settled(copy("NM", 225), cheapWorn), false);
    assert.equal(settled(copy("NM", 225), [...cheapWorn, graded(200, 3)]), true);
    assert.equal(settled(copy("NM", 225), [...cheapWorn, graded(240, 3)]), false, "a dearer one settles nothing");
});

test("an unlabelled copy with a low first grade can only be a played pick or fill up the picks", () => {
    const first = (grade: number, title = "", criteria: Parameters<typeof prospect>[2] = any) => prospect({ title: `Pichu 12/111 Neo Genesis ${title}`, condition: "" }, 6000, criteria,
        { conditionAssessment: { grade } } as Parameters<typeof prospect>[3]);
    assert.deepEqual([3, 4, 5, 7].map(grade => [first(grade).best, first(grade).lastResort]), [[0, true], [1, false], [2, false], [3, false]]);
    assert.deepEqual([first(3, "NM").best, first(3, "NM").lastResort], [3, false], "the seller's title outweighs the first grade");
    assert.equal(first(2, "", nearMint).lastResort, false, "a search for one condition keeps its own order");
    assert.equal(settled(first(3), cheapWorn), true);
    assert.equal(settled(first(3), cheapWorn.slice(0, 4)), false, "still graded when fewer than five can be shown");
    assert.equal(settled(first(4), cheapWorn), false, "a played copy matters while it is the cheapest");
});

test("a copy that only might be cleaner stops mattering at the most a condition step is worth", () => {
    assert.equal(settled(copy("", 110), cheapWorn), false);
    assert.equal(settled(copy("", 125), cheapWorn), true);
    assert.equal(settled(copy("", 60), cheapWorn), false, "a cheaper copy always matters");
    assert.equal(settled(copy("HP", 80), cheapWorn), true, "it can't be better than the played copies that cost less");
});

test("a copy whose full check looked better than played matters while every graded copy as good costs more", () => {
    // Lugia 9/111, December 24: a $390 copy with a first grade of 6 got no delivered price, and the best deal was a 6 at $487.
    const lugia = (first?: number) => prospect({ title: "Lugia 9/111 Neo Genesis Holo", condition: "" }, 39_000, any,
        first ? { conditionAssessment: { grade: first } } as Parameters<typeof prospect>[3] : undefined);
    const played = [232, 306, 355, 400, 450].map(price => graded(price, 1)), found = [...played, graded(487, 2)];
    assert.equal(settled(lugia(6), new Map(found.map(row => [row.cents, row])).values()), false, "the best deal costs more and may be no better");
    assert.equal(settled(lugia(6), found, 2 * DRY_STREAK), false);
    assert.equal(settled(lugia(5), found), true, "a first grade of 5 is no such promise");
    assert.equal(settled(lugia(), found), true, "nobody has looked at this one closely yet");
    assert.equal(settled(lugia(6), played), true, "no graded copy is as good, so the price of a played one decides");
    assert.equal(settled(lugia(6), new Map([...found, graded(380, 2)].map(row => [row.cents, row])).values()), true, "one as good costs less");
});

test("no copy is settled until five can be shown, and damaged ones wait for that", () => {
    assert.equal(settled(copy("", 500), cheapWorn.slice(0, 4)), false);
    assert.equal(settled(copy("", 500), cheapWorn.slice(0, 4), 0, false), true, "unless it could only fill up the picks");
    assert.equal(settled(copy("Damaged", 10), cheapWorn.slice(0, 4)), false);
    assert.equal(settled(copy("Damaged", 10), cheapWorn), true);
});

test("a played copy still matters while a pick costs far more for the same condition", () => {
    // Vaporeon 12/64: one cheap played copy, two dear ones and two clean ones filled the picks while cheaper played copies waited.
    const found = [graded(10.78, 1), graded(34.99, 1), graded(47.69, 1), graded(50, 2), graded(53.86, 3)];
    for (const title of ["HP", "MP", ""]) for (const dry of [0, DRY_STREAK]) assert.equal(settled(copy(title, 17.99), found, dry), false, `${title || "unlabelled"} after ${dry} misses`);
    assert.equal(settled(copy("HP", 17.99), found, DRY_STREAK, false), true, "it could only fill up the picks");
    const fair = [graded(10.78, 1), graded(14.95, 1), graded(16.48, 1), graded(19.31, 1), graded(21.35, 1)];
    assert.equal(settled(copy("HP", 17.99), fair), true, "a little dearer is no reason to go on");
});

test("a long run of misses ends the hunt for unlabelled copies, not for those sold as clean", () => {
    const plain = copy("", 60, nearMint), clean = copy("NM", 60, nearMint);
    assert.equal(settled(plain, [], DRY_STREAK - 1), false);
    assert.equal(settled(plain, [], DRY_STREAK), true);
    assert.equal(settled(clean, [], 100), false);
    assert.equal(settled(copy("", 60), [], DRY_STREAK), false, "any condition: five copies to show come first");
    assert.equal(missed(plain, graded(60, null)), true);
    assert.equal(missed(plain, graded(60, 3)), false);
    assert.equal(missed(clean, graded(60, null)), null);
});

test("a long run of misses never settles a copy that costs less than every graded one", () => {
    const copy = prospect({ title: "Haunter 6/62", condition: "Ungraded" }, 1000, { condition: "any" });
    const played = (cents: number) => Array.from({ length: 6 }, () => ({ cents, level: 1 as const, weight: 1 }));
    assert.equal(settled(copy, played(1500), 24), false);
    assert.equal(settled(copy, played(900), 24), true);
    const hopeful = { ...copy, best: 3 as const };
    assert.equal(settled(hopeful, played(1500), 24), false, "nor one whose first grade was high, when only played copies are known");
    assert.equal(settled(hopeful, played(900), 24), true);
    const unshown = played(1500).map(other => ({ ...other, level: null }));
    assert.equal(settled(copy, unshown, 24), true, "played copies can't be picks in this search, so another one doesn't matter");
});

test("copies are graded by what they probably are for the money", () => {
    const order = (criteria: typeof any | typeof nearMint) => [copy("", 50, criteria), copy("NM", 110, criteria), copy("NM", 200, criteria), copy("HP", 40, criteria)]
        .sort((a, b) => byProspect(a, b, criteria)).map(row => row.cents / 100);
    assert.deepEqual(order(any), [110, 50, 40, 200]);
    assert.deepEqual(order(nearMint), [110, 200, 50, 40]);
});

test("a first grade that counted the printed e-Reader logo as damage doesn't write the copy off", () => {
    // Mewtwo 20/165, December 25: lightly to moderately played by eye, first grade 3, never graded again.
    const seen = (set: string, detail: string, severity = "major") => prospect({ title: "Mewtwo 20/165", condition: "" }, 43_880, { condition: "any", set },
        { conditionAssessment: { grade: 3, findings: [{ area: "front", detail, photoIndices: [1], severity }] } } as Parameters<typeof prospect>[3]).lastResort;
    const logo = "Front is visible; prominent dark oval/loop marking at lower-left border and extensive holo scratching.";
    assert.equal(seen("Expedition Base Set", logo), false);
    assert.equal(seen("Neo Destiny", logo), true, "a set without the logo");
    assert.equal(seen("Expedition Base Set", "Heavy whitening at the lower-left corner; curved crease at the top"), true);
    assert.equal(seen("Expedition Base Set", logo, "minor"), true, "the logo didn't lower this grade");
});

test("a copy whose own seller calls it played doesn't end the look at better ones, whatever grade it got", () => {
    // Kangaskhan 21/64, December 26: a $3.10 copy sold as moderately played was graded 7, and a clean one at $4 was never graded.
    const review = { conditionAssessment: { grade: 7, condition: "near-mint" } } as Parameters<typeof rival>[0];
    const sold = (title: string, criteria: Parameters<typeof rival>[2] = any, condition = "") => rival(review, 310, criteria, { title: `Kangaskhan 21/64 Jungle ${title}`, condition });
    assert.deepEqual(["MP", "LP", "Heavily Played", "", "NM"].map(title => sold(title).level), [1, 2, 0, 3, 3], "saying nothing counts against no copy");
    assert.equal(sold("MP", any, "Near mint or better").level, 1, "whatever eBay's condition field says");
    assert.equal(sold("MP", nearMint).level, 3, "a search for one condition goes by the photos alone");
    const better = prospect({ title: "Kangaskhan 21/64 Jungle", condition: "" }, 400, any, { conditionAssessment: { grade: 7 } } as Parameters<typeof prospect>[3]);
    assert.equal(settled(better, [sold("MP")], 0, false), false);
    assert.equal(settled(better, [sold("")], 0, false), true, "a clean one at $3.10 does settle it");
});

test("a copy sold as lightly played matters at any price until one as good costs less", () => {
    const played = Array.from({ length: 6 }, (_, i) => graded(70 + i, 1));
    assert.equal(settled(copy("LP", 200), played), false);
    assert.equal(settled(copy("LP", 200), [...played, graded(150, 2)]), true);
    assert.equal(settled(copy("", 200), played), true, "one whose title says nothing stops at the most a step is worth");
});
