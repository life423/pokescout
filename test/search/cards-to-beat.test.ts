import assert from "node:assert/strict";
import test from "node:test";
import { matchesRawCondition, rawConditionFilters } from "../../shared/card-search.ts";
import { filledSpots, isBeaten, keptCopies, leftToCheck, searchSpots, stackCopies, type Copy } from "../../client/src/components/find/cards-to-beat.ts";
import type { CheckedPhoto } from "../../client/src/components/find/search-progress-view.ts";

const copy = (id: string, spot: number, price: number, delivered = true): Copy => ({ id, image: "", price, delivered, spot });
const ids = (stacks: Copy[][]) => stacks.map(stack => stack.map(item => item.id));

test("each condition filter opens only the spots it can fill", () => {
    const names = (filter: string) => searchSpots(filter).map(spot => spot.name);
    assert.deepEqual(names("any"), ["Near mint or better", "Lightly played", "Moderately played", "Heavily played", "Damaged"]);
    assert.deepEqual(names("near-mint"), ["Near mint or better"]);
    assert.deepEqual(names("mint-or-near-mint"), ["Mint", "Near mint"]);
    assert.ok(!searchSpots("exclude-damaged").some(spot => spot.conditions!.includes("damaged")));
    assert.ok(searchSpots("any").some(spot => spot.conditions!.includes("damaged")));
    for (const filter of rawConditionFilters) assert.ok(names(filter).length > 0, filter);
    assert.deepEqual(searchSpots("any", "PSA 9"), [{ name: "PSA 9", conditions: null }]);
});

test("every condition a filter accepts has a spot, so no kept copy goes missing", () => {
    for (const filter of rawConditionFilters) for (const [condition, grade] of [["mint", 9], ["near-mint", 7], ["lightly-played", 6], ["moderately-played", 4], ["heavily-played", 3], ["damaged", 1]] as const)
        assert.equal(searchSpots(filter).some(spot => spot.conditions!.includes(condition)), matchesRawCondition(filter, { condition, grade }), `${filter} / ${condition}`);
});

test("only kept copies with a known condition take a spot, oldest check first", () => {
    const photo = (id: string, verdict: CheckedPhoto["verdict"], condition?: string, kept?: boolean): CheckedPhoto => ({ id, image: "", verdict, look: "condition", condition, kept });
    const photos = [photo("rechecking", "busy", "lightly-played", true), photo("first look", "pass"), photo("out", "fail", "near-mint"), photo("mint", "pass", "mint"), photo("unpriced", "pass", "mint")];
    const listings = photos.filter(item => item.id !== "unpriced").map(({ id }) => ({ id, image: null, price: 10, delivered: true }));
    assert.deepEqual(keptCopies(photos, listings, searchSpots("any")).map(item => [item.id, item.spot]), [["mint", 0], ["rechecking", 1]]);
    assert.deepEqual(keptCopies(photos, listings, searchSpots("any", "PSA 9")).map(item => item.id), ["mint", "first look", "rechecking"]);
});

test("a search that is over shows only the spots that hold a copy", () => {
    const photo = (id: string, condition: string, verdict: CheckedPhoto["verdict"] = "pass"): CheckedPhoto => ({ id, image: "", verdict, look: "condition", condition });
    const photos = [photo("a", "damaged"), photo("b", "lightly-played"), photo("out", "heavily-played", "fail")], listings = photos.map(({ id }) => ({ id, image: null, price: 10, delivered: true }));
    const filled = filledSpots(photos, listings, searchSpots("any"));
    assert.deepEqual(filled.map(spot => spot.name), ["Lightly played", "Damaged"]);
    assert.deepEqual(keptCopies(photos, listings, filled).map(item => [item.id, item.spot]), [["b", 0], ["a", 1]]);
    assert.equal(filledSpots([], listings, searchSpots("any")).length, 5, "with no copy at all every spot stays");
});

test("the cheapest delivered copy leads, and unknown shipping never beats it", () => {
    assert.deepEqual(ids(stackCopies([copy("a", 0, 50), copy("b", 0, 40), copy("c", 0, 5, false), copy("d", 1, 9)], 2)), [["b", "a", "c"], ["d"]]);
});

test("the search's own winner always leads its spot", () => {
    assert.deepEqual(ids(stackCopies([copy("a", 0, 50), copy("b", 0, 40)], 1, "a")), [["a", "b"]]);
});

test("a spot is beaten only by a cheaper copy in a better condition with a known total", () => {
    const beaten = (better: Copy, worse: Copy) => isBeaten([[better], [worse]], 1);
    assert.equal(beaten(copy("a", 0, 30), copy("b", 1, 40)), true);
    assert.equal(beaten(copy("a", 0, 40), copy("b", 1, 40)), false);
    assert.equal(beaten(copy("a", 0, 30, false), copy("b", 1, 40)), false);
    assert.equal(beaten(copy("a", 0, 30), copy("b", 1, 40, false)), false);
    assert.equal(isBeaten([[copy("a", 0, 90)], [copy("b", 1, 40)]], 0), false, "a more worn copy never beats a better one");
    assert.equal(isBeaten([[], []], 1), false);
});

test("the count moves from first looks to condition checks and ends when the search is choosing", () => {
    const at = { planned: 40, identified: 12, matched: 7, assessed: 6, graded: false, choosing: false };
    assert.deepEqual(leftToCheck(at), { count: 28, label: "still to check" });
    assert.deepEqual(leftToCheck({ ...at, identified: 40 }), { count: 1, label: "condition check left" });
    assert.equal(leftToCheck({ ...at, identified: 40, graded: true }).count, 0);
    assert.deepEqual(leftToCheck({ ...at, choosing: true }), { count: 28, label: "not checked" }, "a search that ran out of time never says 0 left");
    assert.equal(leftToCheck({ ...at, identified: 40, choosing: true }).count, 0);
});
