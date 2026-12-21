// Synthetic titles only.
import assert from "node:assert/strict";
import test from "node:test";
import { isOtherCopy, median, medianInterval, saleTitleBand } from "../../scripts/answer-key/sale-titles.ts";

test("hit points and ex card names are never read as a condition", () => {
    assert.equal(saleTitleBand("Kangaskhan 5/64 90 HP Holo Jungle"), null);
    assert.equal(saleTitleBand("Chansey HP 120 Holo 3/102"), null);
    assert.equal(saleTitleBand("Charizard ex 199/165 Special Illustration"), null);
    assert.equal(saleTitleBand("Kangaskhan 90 HP Holo LP"), "LP");
    assert.equal(saleTitleBand("Chansey 3/102 Holo HP"), "HP");
});

test("plain conditions are read and mixed claims are left out", () => {
    assert.equal(saleTitleBand("Scyther 10/64 Near Mint"), "NM");
    assert.equal(saleTitleBand("Scyther 10/64 lightly played"), "LP");
    assert.equal(saleTitleBand("Scyther 10/64 MP"), "MP");
    assert.equal(saleTitleBand("Scyther 10/64 creased"), "DMG");
    assert.equal(saleTitleBand("Scyther 10/64 NM/LP"), null);
    assert.equal(saleTitleBand("Scyther 10/64 mint!"), null);
});

test("other prints, slabs and lots are kept out of the comparison", () => {
    for (const title of ["Zapdos 1st Edition NM", "Zapdos Japanese LP", "PSA 8 Zapdos", "Zapdos lot of 3", "Zapdos 3x LP", "Zapdos non-holo NM", "Dark Gyarados Prerelease LP"]) assert.ok(isOtherCopy(title), title);
    assert.ok(!isOtherCopy("Zapdos 15/62 Fossil Holo Unlimited LP"));
});

test("medians are plain and their interval is repeatable and widens with a thin sample", () => {
    assert.equal(median([]), null);
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([1, 2, 3, 4]), 2.5);
    assert.equal(medianInterval([1, 2]), null);
    const thin = medianInterval([1, 5, 9])!, thick = medianInterval(Array.from({ length: 90 }, (_, index) => 1 + (index % 9)))!;
    assert.deepEqual(medianInterval([1, 5, 9]), thin);
    assert.ok(thin[1] - thin[0] > thick[1] - thick[0]);
});
