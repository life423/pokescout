import assert from "node:assert/strict";
import test from "node:test";
import { priceAxis, railPosition, railState, ruledOutReasons, stemLevels, type CheckedPhoto } from "../../client/src/search-progress-view.ts";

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

test("kept copies at close prices step up so their thumbnails don't overlap", () => {
    assert.deepEqual(stemLevels([.1, .2, .5, .13], .05), [0, 0, 0, 1]);
    assert.deepEqual(stemLevels([.1, .12, .5, .13], .05), [0, -1, 0, 1], "a raised stem keeps clear of the label below it");
    assert.deepEqual(stemLevels([.1, .14, .15, .5], .05, 2), [0, 1, -1, 0], "a copy with no room becomes a point only");
});
