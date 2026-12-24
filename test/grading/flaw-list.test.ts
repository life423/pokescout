import "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { userPhotoGradeBody } from "../../server/ai/text.ts";
import { countFlaws, flawListPrompt, flawListRequest, FLAW_LIST_INSTRUCTIONS, validFlawList, ZONES, type Flaw, type FlawList } from "../../server/grading/flaw-list.ts";

const flaw = (overrides: Partial<Flaw> = {}): Flaw => ({ seen: "One white dot on the tip.", photos: [2], kind: "whitening", inCard: "yes", size: "pinpoint", ...overrides });
const even = { leftShare: 50, topShare: 50 };
const list = (flaws: Record<string, Flaw[]> = {}, changes: Record<string, unknown> = {}) => ({
    ...Object.fromEntries(ZONES.map(({ key }) => [key, { view: "clear", flaws: flaws[key] ?? [] }])), centering: { front: even, back: even }, ...changes,
}) as FlawList;
const grade = (value: FlawList, rule: "strict" | "loose" | "definite" = "strict") => countFlaws(value, rule).grade;

test("the list has eighteen separate spots and never asks for a grade", () => {
    assert.equal(new Set(ZONES.map(zone => zone.key)).size, 18);
    assert.equal(new Set(ZONES.map(zone => zone.place)).size, 10, "four corners, four edges and two surfaces");
    assert.doesNotMatch(FLAW_LIST_INSTRUCTIONS, /PSA|gem|near mint/i);
});

test("every photo is named for what it shows, and the request is one the grader accepts", () => {
    assert.deepEqual(JSON.parse(flawListPrompt(["front", "back", "back-top-left"])).photos[2], { photo: 3, shows: "back-top-left" });
    const image = "data:image/jpeg;base64," + Buffer.from("photo").toString("base64").padEnd(8, "=");
    assert.equal(userPhotoGradeBody(flawListRequest([image, image], ["front", "back"])).store, false);
    assert.throws(() => flawListRequest([image, image], ["back", "front"]), /front/);
});

test("separate flaws add up, by the rule chosen beforehand", () => {
    const at = (count: number, size: Flaw["size"] = "pinpoint") => list(Object.fromEntries(ZONES.slice(0, count).map(({ key }) => [key, [flaw({ size })]])));
    assert.deepEqual([0, 1, 2, 3].map(count => grade(at(count))), [10, 10, 9, 8]);
    assert.deepEqual([0, 1, 2, 3, 7].map(count => grade(at(count), "loose")), [10, 10, 10, 9, 8]);
    assert.deepEqual([1, 2].map(count => grade(at(count, "small"))), [9, 8]);
    assert.equal(grade(at(1, "obvious")), 7);
    assert.equal(grade(at(1, "obvious"), "loose"), 8);
    assert.equal(grade(list({ "back-surface": [flaw({ kind: "crease", size: "small" })] })), 5);
});

test("wear on both sides of one corner is one flaw, and the back is mirrored", () => {
    const small = [flaw({ size: "small" })];
    assert.equal(grade(list({ "front-corner-top-left": small, "back-corner-top-right": small })), 9);
    assert.equal(grade(list({ "front-corner-top-left": small, "back-corner-top-left": small })), 8);
    assert.equal(grade(list({ "front-edge-top": small, "back-edge-top": small })), 9);
});

test("a mark that may be dust counts half", () => {
    assert.equal(grade(list({ "front-surface": [flaw({ inCard: "maybe" }), flaw({ inCard: "maybe" })] })), 10);
    assert.equal(grade(list({ "front-surface": [flaw(), flaw({ inCard: "maybe" })] })), 9);
});

test("off-center printing and unseen spots limit the grade", () => {
    const centered = (front: number, back = 50) => grade(list({}, { centering: { front: { leftShare: front, topShare: null }, back: { leftShare: 50, topShare: back } } }));
    assert.deepEqual([45, 55, 44, 61, 66, 75].map(front => centered(front)), [10, 10, 9, 8, 7, 6]);
    assert.deepEqual([75, 24, 95].map(back => centered(50, back)), [10, 9, 8]);
    const hide = (...keys: string[]) => grade(list({}, Object.fromEntries(keys.map(key => [key, { view: "hidden", flaws: [] }]))));
    assert.equal(hide("front-corner-top-left"), 10, "the back shows the same corner");
    assert.equal(hide("front-corner-top-left", "back-corner-top-right"), 9);
    assert.equal(hide("front-surface"), 9);
    assert.equal(hide(...ZONES.filter(zone => zone.kind === "corner").map(zone => zone.key)), null);
});

test("an incomplete list, or one citing a photo that wasn't sent, isn't counted", () => {
    assert.ok(validFlawList(list({ "back-surface": [flaw()] }), 2));
    assert.ok(!validFlawList(list({ "back-surface": [flaw({ photos: [3] })] }), 2));
    assert.ok(!validFlawList(list({ "back-surface": [flaw({ photos: [] })] }), 2));
    assert.ok(!validFlawList({ ...list(), "back-surface": undefined }, 2));
    assert.ok(!validFlawList(null, 2));
});

test("the definite rule ignores marks that may be dust and goes by the largest real flaw", () => {
    const maybe = flaw({ inCard: "maybe", size: "obvious" });
    const by = (...flaws: Flaw[]) => grade(list({ "back-corner-top-left": flaws }), "definite");
    assert.deepEqual([by(), by(maybe), by(flaw(), flaw()), by(flaw(), flaw({ size: "small" })), by(flaw({ size: "obvious" }))], [10, 10, 9, 8, 6]);
    assert.equal(grade(list({}, { centering: { front: { leftShare: 58, topShare: 50 }, back: even } }), "definite"), 9);
});
