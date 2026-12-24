import assert from "node:assert/strict";
import test from "node:test";
import { isKept, ruledOutReasons, startCheck, type CheckedPhoto } from "../../client/src/search-progress-view.ts";

const photo = (id: string, verdict: CheckedPhoto["verdict"], note?: string): CheckedPhoto => ({ id, image: "", verdict, look: "identity", note });

test("the ruled-out tray groups reasons, most common first, and never holds copies still open", () => {
    assert.deepEqual(ruledOutReasons([photo("a", "fail", "Different card"), photo("b", "unchecked", "Skipped"), photo("c", "fail", "Different card"),
        photo("d", "fail", "Anniversary reprint"), photo("e", "pass", "Your card"), photo("f", "busy")]),
    [{ note: "Different card", count: 2 }, { note: "Anniversary reprint", count: 1 }]);
});

test("a copy that passed stays kept, with its condition, through another check, then follows the new verdict", () => {
    const next = { id: "a", image: "", look: "condition" as const };
    const checking = startCheck([photo("b", "busy"), { ...photo("a", "pass"), condition: "near-mint" }], next);
    assert.deepEqual(checking.map(item => item.id), ["a", "b"]);
    assert.equal(checking[0]!.verdict, "busy");
    assert.equal(checking[0]!.condition, "near-mint");
    assert.ok(isKept(checking[0]!));
    assert.ok(isKept(startCheck(checking, next)[0]!), "a retried check changes nothing");
    for (const verdict of ["fail", "unchecked"] as const) {
        assert.ok(!isKept({ ...checking[0]!, verdict }));
        assert.ok(!isKept(startCheck([photo("a", verdict)], next)[0]!));
    }
    assert.ok(!isKept(startCheck([], next)[0]!));
});
