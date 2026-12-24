import assert from "node:assert/strict";
import test from "node:test";
import { byProspect, DRY_STREAK, missed, prospect, settled, type Rival } from "../../server/search/grade-need.ts";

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

test("a clean copy matters at any price until two clean ones cost no more", () => {
    assert.equal(settled(copy("NM", 225), cheapWorn), false);
    assert.equal(settled(copy("NM", 225), [...cheapWorn, graded(200, 3)]), false, "one strong grade may be wrong");
    assert.equal(settled(copy("NM", 225), [...cheapWorn, graded(200, 3), graded(210, 3)]), true);
    assert.equal(settled(copy("NM", 225), [...cheapWorn, graded(200, 3), graded(240, 3)]), false, "a dearer one settles nothing");
});

test("a copy that only might be cleaner stops mattering at the most a condition step is worth", () => {
    assert.equal(settled(copy("", 110), cheapWorn), false);
    assert.equal(settled(copy("", 125), cheapWorn), true);
    assert.equal(settled(copy("", 60), cheapWorn), false, "a cheaper copy always matters");
    assert.equal(settled(copy("HP", 80), cheapWorn), true, "it can't be better than the played copies that cost less");
});

test("no copy is settled until five can be shown, and damaged ones wait for that", () => {
    assert.equal(settled(copy("", 500), cheapWorn.slice(0, 4)), false);
    assert.equal(settled(copy("", 500), cheapWorn.slice(0, 4), 0, false), true, "unless it could only fill up the picks");
    assert.equal(settled(copy("Damaged", 10), cheapWorn.slice(0, 4)), false);
    assert.equal(settled(copy("Damaged", 10), cheapWorn), true);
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
