import test from "node:test";
import assert from "node:assert/strict";
import { addLookPhoto, answerLook, ANYTHING_ELSE, closeOpenQuestion, couldBeMint, hasNewPhotos, mintSteps, needsPhoto, noteRead, skipLook, writeNote, startMintCheck, type MintLook } from "../../shared/mint-check.ts";

const look: MintLook = { id: "corner", side: "back", at: { x: .9, y: .9 }, zoom: 3, place: "Back corner", question: "Do you see white here?", how: "", take: "", frame: "corner" };

test("mint check: offered from an 8, never on a lower, missing or refused grade", () => {
    assert.deepEqual([10, 9, 8, 7, 3, null].map(psa => couldBeMint({ status: "graded", psa })), [true, true, true, false, false, false]);
    assert.equal(couldBeMint({ status: "retake", psa: 9 }), false);
});

test("mint check: Yes and Not sure ask for a close-up, No moves on", () => {
    assert.equal(answerLook(startMintCheck(), look, "yes").at, 0);
    assert.equal(answerLook(startMintCheck(), look, "not-sure").at, 0);
    assert.equal(answerLook(startMintCheck(), look, "no").at, 1);
    assert.equal(needsPhoto({ ...look, question: undefined }, undefined), true);
});

test("mint check: only a kept photo pays for a final look", () => {
    const yes = answerLook(startMintCheck(), look, "yes");
    assert.equal(hasNewPhotos(skipLook(yes, look)), false);
    const added = addLookPhoto(yes, look, "data:x");
    assert.equal(hasNewPhotos(added), true);
    assert.equal(hasNewPhotos(answerLook({ ...added, at: 0 }, look, "no")), false);
    assert.equal(hasNewPhotos(skipLook({ ...added, at: 0 }, look)), false);
});

const other: MintLook = { ...look, id: "holo" }, sun: MintLook = { ...look, id: "sun", question: undefined, ask: "Take one in bright sun" };
const ids = (progress: Parameters<typeof mintSteps>[1]) => mintSteps([look, other], progress).steps.map(step => step.id);

test("mint check: a note adds its photos right after its look, or after the last one", () => {
    const here = noteRead(writeNote(startMintCheck(), look.id, "a dot"), look, [sun]);
    assert.deepEqual([ids(here), here.at], [["corner", "sun", "holo"], 1]);
    const end = noteRead({ ...startMintCheck(), at: 2 }, null, [sun]);
    assert.deepEqual([ids(end), end.at, end.closed, end.followUps[ANYTHING_ELSE]?.length], [["corner", "holo", "sun"], 2, true, 1]);
});

test("mint check: nothing typed, or nothing a photo could show, asks for no photo", () => {
    for (const done of [closeOpenQuestion({ ...startMintCheck(), at: 2 }), noteRead({ ...startMintCheck(), at: 2 }, null, [])]) {
        assert.deepEqual([ids(done), done.closed, hasNewPhotos(done)], [["corner", "holo"], true, false]);
    }
});

test("mint check: replacing a note drops the photos it had asked for", () => {
    const added = addLookPhoto(noteRead(startMintCheck(), look, [sun]), sun, "data:x");
    const changed = answerLook({ ...added, at: 0 }, look, "no");
    assert.deepEqual([ids(changed), changed.photos, changed.notes[look.id]], [["corner", "holo"], {}, ""]);
});
