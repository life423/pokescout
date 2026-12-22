import assert from "node:assert/strict";
import test from "node:test";
import { priceAxis, railPosition, railState, ruledOutReasons, seatRail, startCheck, type CheckedPhoto } from "../../client/src/search-progress-view.ts";

const photo = (id: string, verdict: CheckedPhoto["verdict"], note?: string): CheckedPhoto => ({ id, image: "", verdict, look: "identity", note });

test("the ruled-out tray groups reasons, most common first, and never holds unsure copies", () => {
    assert.deepEqual(ruledOutReasons([photo("a", "fail", "Different card"), photo("b", "unchecked", "Skipped"), photo("c", "fail", "Different card"),
        photo("d", "fail", "Anniversary reprint"), photo("e", "pass", "Your card"), photo("f", "busy")]),
    [{ note: "Different card", count: 2 }, { note: "Anniversary reprint", count: 1 }]);
});

test("rail states follow the photo verdicts", () => {
    assert.equal(railState(undefined), "listed");
    assert.deepEqual((["busy", "pass", "fail", "unchecked"] as const).map(verdict => railState(photo("x", verdict))), ["busy", "kept", "ruled-out", "unsure"]);
});

test("the price axis uses round steps and ignores a lone outlier", () => {
    const axis = priceAxis([42, 55, 58.4, 64.1, 71.95, 80, 95, 110, ...Array(60).fill(70), 5000]);
    assert.deepEqual(axis.ticks, [40, 60, 80, 100, 120]);
    assert.equal(railPosition(5000, axis), 1);
    assert.equal(railPosition(80, axis), .5);
    assert.deepEqual(priceAxis([]).ticks, []);
    assert.equal(axis.log, false);
});

test("a field spanning hundreds to thousands of dollars gets a logarithmic axis", () => {
    const axis = priceAxis([45, 60, 80, 120, 160, 240, 330, 1757, 2007, 3246, 4537, 5007, 6000, 15000]);
    assert.equal(axis.log, true);
    assert.equal(axis.ticks[0], 20);
    assert.equal(axis.ticks.at(-1), 20000);
    assert.ok(axis.ticks.length <= 6);
    assert.ok(railPosition(160, axis) > .3, "the cheap field takes real room");
    assert.equal(railPosition(5, axis), 0);
});

const seats = (at: number[], rows: number, seated?: Map<string, number>, room = 50) => seatRail(at.map((value, i) => ({ id: String(i), at: value, room })), rows, seated);

test("kept copies at close prices step up so their thumbnails don't overlap", () => {
    assert.deepEqual([...seats([100, 200, 500, 130], 3).entries()].sort(), [["0", 0], ["1", 0], ["2", 0], ["3", 1]]);
    assert.equal(seats([100, 120, 500, 130], 3).get("1"), -1, "a raised stem keeps clear of the label below it");
    assert.equal(seats([100, 140, 150, 500], 2).get("2"), -1, "a copy with no room becomes a point only");
});

test("a kept copy never loses its photo to a new arrival", () => {
    const before = new Map([["0", 0]]);
    assert.deepEqual([...seats([100, 90], 1, before).entries()], [["0", 0], ["1", -1]]);
    assert.equal(seats([100, 90], 1).get("0"), -1, "without the seat the cheaper newcomer would have taken it");
    assert.equal(seats([100], 1, new Map([["0", 1]])).get("0"), 0, "a row that no longer exists is seated again");
});

test("a copy that passed stays kept through its condition check, then follows the new verdict", () => {
    const next = { id: "a", image: "", look: "condition" as const };
    const checking = startCheck([photo("b", "busy"), photo("a", "pass", "Your card")], next);
    assert.deepEqual(checking.map(item => item.id), ["a", "b"]);
    assert.equal(checking[0]!.verdict, "busy");
    assert.equal(railState(checking[0]), "kept");
    assert.equal(railState(startCheck(checking, next)[0]), "kept", "a retried check changes nothing");
    assert.equal(railState({ ...checking[0]!, verdict: "fail" }), "ruled-out");
    assert.equal(railState({ ...checking[0]!, verdict: "unchecked" }), "unsure");
    for (const verdict of ["fail", "unchecked"] as const) assert.equal(railState(startCheck([photo("a", verdict)], next)[0]), "busy");
    assert.equal(railState(startCheck([], next)[0]), "busy");
});
