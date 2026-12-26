import assert from "node:assert/strict";
import test from "node:test";
import { byProspect, DRY_STREAK, missed, priceForGrade, prospect, rival, settled, type Rival } from "../../server/search/grade-need.ts";

const any = { condition: "any" as const }, nearMint = { condition: "near-mint" as const };
const copy = (title: string, dollars: number, criteria: Parameters<typeof prospect>[2] = any, condition = "Near mint or better") =>
    prospect({ title: `Pichu 12/111 Neo Genesis ${title}`, condition }, dollars * 100, criteria);
const graded = (dollars: number, level: Rival["level"]): Rival => ({ cents: dollars * 100, level, weight: 1 });
const cheapWorn = Array.from({ length: 6 }, (_, i) => graded(70 + i, 1));

test("a title sets how good a copy could be, and eBay's own condition field never counts as a promise", () => {
    assert.deepEqual(["NM", "", "LP", "MP", "HP", "Damaged"].map(word => copy(word, 50).best), [3, 3, 2, 1, 1, 0], "one that says nothing may still be clean, though nothing promises it");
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
    assert.deepEqual([3, 4, 5, 7].map(grade => [first(grade).best, first(grade).lastResort]), [[0, true], [1, false], [3, false], [3, false]], "of 182 with a first grade of 5 or more, 47 came to 7 or better");
    assert.deepEqual([first(5, "MP").best, first(7, "MP").best, first(7, "LP").best], [1, 1, 2], "but no better than its own seller calls it");
    assert.deepEqual([first(3, "NM").best, first(3, "NM").lastResort], [3, false], "the seller's title outweighs the first grade");
    assert.equal(byProspect(first(2, "", nearMint), { ...first(5, "", nearMint), cents: 9000 }, nearMint) > 0, true, "a search for clean copies grades it after the others");
    const sevens = Array.from({ length: 5 }, () => graded(70, 3));
    assert.equal(settled(first(3, "", nearMint), sevens), false, "but a cheaper one is still graded once five clean ones are found");
    assert.equal(settled({ ...first(3, "", nearMint), cents: 7100 }, sevens), true);
    assert.equal(first(2, "", { condition: "lightly-played" }).lastResort, false, "a search for another single condition keeps its own order");
    assert.equal(settled(first(3), cheapWorn), true);
    assert.equal(settled(first(3), cheapWorn.slice(0, 4)), false, "still graded when fewer than five can be shown");
    assert.equal(settled(first(4), cheapWorn), false, "a played copy matters while it is the cheapest");
});

test("a copy that only might be cleaner stops mattering at the most a condition step is worth", () => {
    assert.equal(settled(copy("LP", 110), cheapWorn), false);
    assert.equal(settled(copy("LP", 125), cheapWorn), true);
    assert.equal(settled(copy("", 175), cheapWorn), false, "an unlabelled one could be two steps better");
    assert.equal(settled(copy("", 180), cheapWorn), true);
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
    assert.equal(settled(lugia(4), found), true, "a first grade of 4 is no such promise");
    assert.equal(settled(lugia(), found), false, "nobody has looked at this one yet, so it could still win");
    assert.equal(settled(lugia(), [...found, graded(150, 1)]), true, "not at 2.6 times the price of a played one");
    assert.equal(settled(lugia(6), played), false, "it may be clean, and a played copy at $232 isn't cheap enough to beat that");
    assert.equal(settled(lugia(6), [...played, graded(150, 1)], 0, false), true, "one at $150 is");
    assert.equal(settled(lugia(6), new Map([...found, graded(380, 2)].map(row => [row.cents, row])).values()), false, "a 6 for $10 less doesn't rule out a clean one");
    assert.equal(settled(lugia(6), new Map([...found, graded(380, 3)].map(row => [row.cents, row])).values()), true, "a clean one for less does");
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
    const hopeful = { ...copy, best: 3 as const, unproven: false };
    assert.equal(settled(hopeful, played(1500), 24), false, "nor one whose first grade was high, when only played copies are known");
    assert.equal(settled(hopeful, played(900), 24), false, "nor one that may be clean: only its own price can settle it");
    assert.equal(settled(hopeful, played(300), 24), true, "so played copies at a third of its price do");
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
    const sold = (title: string, criteria: Parameters<typeof rival>[2] = any) => rival(review, 310, criteria, { title: `Kangaskhan 21/64 Jungle ${title}`, condition: "" });
    assert.equal(sold("MP").level, 1);
    assert.equal(sold("LP").level, 2);
    assert.equal(rival(review, 310, any, { title: "Kangaskhan 21/64 Jungle MP", condition: "Near mint or better" }).level, 1, "whatever eBay's condition field says");
    assert.equal(sold("Heavily Played").level, 0);
    assert.deepEqual([sold(""), sold("NM"), sold("NM/LP")].map(copy => copy.level), [3, 3, 3], "saying nothing counts against no copy");
    assert.equal(sold("MP", nearMint).level, null, "in a search for clean copies it fills no place either");
    const better = prospect({ title: "Kangaskhan 21/64 Jungle", condition: "" }, 420, any, { conditionAssessment: { grade: 6 } } as Parameters<typeof prospect>[3]);
    assert.equal(settled(better, [sold("MP")], 0, false), false);
    assert.equal(settled(better, [sold("")], 0, false), true, "a clean one at $3.10 does settle it");
});

test("a cheaper clean copy settles a dearer one only when no higher grade could make up for the price", () => {
    const maybe = (cents: number) => prospect({ title: "Dark Machamp 27/82 NM", condition: "" }, cents, any);
    const clean = (grade: number) => [{ cents: 1000, level: 3 as const, weight: 1, grade }];
    assert.equal(settled(maybe(1300), clean(7), 0, false), false, "a 9 is worth two steps more than a 7");
    assert.equal(settled(maybe(1330), clean(7), 0, false), true);
    assert.equal(settled(maybe(1010), clean(9), 0, false), true);
});

test("a copy that may be clean and comes out lightly played is no miss, and settles nothing dearer", () => {
    const seen = (grade: number, cents: number, criteria: Parameters<typeof prospect>[2] = any) =>
        prospect({ title: "Pichu 12/111 Neo Genesis", condition: "" }, cents, criteria, { conditionAssessment: { grade } } as Parameters<typeof prospect>[3]);
    assert.deepEqual([5, 6].map(grade => missed(seen(grade, 1500), graded(1500, 2))), [false, false]);
    assert.deepEqual([5, 6].map(grade => missed(seen(grade, 1500), graded(1500, 1))), [true, true]);
    assert.equal(missed(seen(7, 1500), graded(1500, 2)), true, "a first grade of 7 promised more");
    assert.equal(missed(seen(6, 1500, nearMint), { ...graded(1500, 2), level: null }), true, "nor does it fit a search for clean copies");
    // Five lightly played copies at $120 and a played one at $35: a $100 copy first graded 6 is still the cheapest of its kind.
    const known = [...Array.from({ length: 5 }, () => graded(120, 2)), graded(35, 1)];
    assert.equal(settled(seen(6, 10000), known), false);
});

test("what the card sells for in each condition decides which copies could still win", () => {
    // Most played copies of this card fetch nearly what clean ones do, so a dearer copy has little to offer over a cheap played one.
    const flat = { NM: 10_000, LP: 9_000, MP: 8_000 }, steep = { NM: 40_000, LP: 15_000, MP: 8_000 };
    const maybe = (dollars: number) => copy("", dollars);
    assert.deepEqual([maybe(80), maybe(95), maybe(340)].map(row => settled(row, cheapWorn, 0, true, flat)), [false, true, true]);
    assert.deepEqual([maybe(80), maybe(95), maybe(340), maybe(360)].map(row => settled(row, cheapWorn, 0, true, steep)), [false, false, false, true]);
    assert.equal(settled(maybe(175), cheapWorn, 0, true, { MP: 8_000 }), false, "with one condition known, the usual premium places the others");
    assert.ok(priceForGrade(9_000, 7, steep) < priceForGrade(4_000, 4, steep) && priceForGrade(9_000, 7, flat) > priceForGrade(4_000, 4, flat), "and which one is shown as leading meanwhile");
});

test("a copy sold as played is graded in a search for clean ones only while none is found", () => {
    const played = (criteria: Parameters<typeof prospect>[2]) => settled(prospect({ title: "Wigglytuff 16/64 (MP)", condition: "" }, 1799, criteria), [graded(26, 3)]);
    assert.equal(played(nearMint), true);
    assert.equal(played({ condition: "lightly-played-or-better" }), true);
    assert.equal(played(any), false);
    assert.equal(settled(copy("LP", 18, nearMint), []), false);
});
