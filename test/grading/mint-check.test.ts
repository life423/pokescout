import test from "node:test";
import assert from "node:assert/strict";
import { capGrade, FIRST_LOOK_TOP, mintTop, addLookPhoto, answerLook, ANYTHING_ELSE, backCorners, closeOpenQuestion, couldBeMint, hasNewPhotos, mintSteps, needsPhoto, nextSkipped, noteRead, reopen, skipLook, writeNote, startMintCheck, type MintLook } from "../../shared/mint-check.ts";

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

test("mint check: a first look shows 8 at most", () => {
    assert.deepEqual(capGrade({ psa: 10, cgc: 10 }, FIRST_LOOK_TOP), { psa: 8, cgc: 8.5 });
    assert.deepEqual(capGrade({ psa: 9, cgc: 9.5 }, FIRST_LOOK_TOP), { psa: 8, cgc: 8.5 });
    assert.deepEqual(capGrade({ psa: 10, cgc: 10 }, 9), { psa: 9, cgc: 9.5 });
    assert.deepEqual(capGrade({ psa: 6, cgc: 6.5 }, FIRST_LOOK_TOP), { psa: 6, cgc: 6.5 });
});

test("mint check: a 9 takes the whole check, a 10 both lamp photos too", () => {
    const proof: MintLook = { ...look, id: "proof", question: undefined }, left: MintLook = { ...proof, id: "left", lamp: true }, right: MintLook = { ...left, id: "right" };
    const looks = [proof, look, left, right], start = startMintCheck();
    const spots = answerLook(addLookPhoto(start, proof, "data:x"), look, "no"), end = closeOpenQuestion;
    const lamps = (progress: typeof start) => addLookPhoto(addLookPhoto(progress, left, "data:l"), right, "data:r");
    assert.equal(mintTop(looks, start), 8);
    assert.equal(mintTop(looks, lamps(spots)), 8, "stopped before the end");
    assert.equal(mintTop(looks, end(lamps(spots))), 10);
    assert.equal(mintTop(looks, end(skipLook(addLookPhoto(spots, left, "data:l"), right))), 9, "one lamp photo");
    assert.equal(mintTop(looks, end(skipLook(skipLook(spots, left), right))), 9);
    assert.equal(mintTop(looks, end(lamps(answerLook(skipLook(start, proof), look, "no")))), 8, "a spot was skipped");
    assert.equal(mintTop(looks, end(lamps(skipLook(answerLook(addLookPhoto(start, proof, "data:x"), look, "yes"), look)))), 8, "a flaw was named and its photo skipped");
    assert.equal(mintTop([look], end(answerLook(start, look, "no"))), 8, "nothing new to look at");
    const noted = noteRead(addLookPhoto(start, proof, "data:x"), look, [sun]);
    assert.equal(mintTop(looks, end(noted)), 8, "the photo a note asked for is missing");
    assert.equal(mintTop(looks, end(addLookPhoto(noted, sun, "data:s"))), 9);
});

test("mint check: opened again, it asks only for what was skipped and looks again only at something new", () => {
    const left: MintLook = { ...look, id: "left", question: undefined, lamp: true }, looks = [look, other, left];
    const ended = closeOpenQuestion(skipLook(answerLook(addLookPhoto(startMintCheck(), look, "data:x"), other, "no"), left));
    const again = reopen(looks, ended);
    assert.deepEqual([again.at, again.closed, hasNewPhotos(again)], [2, true, false]);
    assert.equal(hasNewPhotos(nextSkipped(looks, skipLook(again, left))), false);
    const added = addLookPhoto(again, left, "data:l");
    assert.deepEqual([nextSkipped(looks, added).at, hasNewPhotos(added)], [3, true]);
    assert.equal(hasNewPhotos(reopen(looks, added)), true, "a photo added before stopping still counts");
});

test("mint check: always starts with the four back corners, and a 9 needs all of them", () => {
    const corners = backCorners({ x: .1, y: .2, width: .5, height: .6 });
    assert.deepEqual(corners.map(item => item.corner), ["top-left", "top-right", "bottom-right", "bottom-left"]);
    assert.ok(corners.every(item => item.side === "back" && !item.question && needsPhoto(item, undefined) && item.at.x > .1 && item.at.x < .6 && item.at.y > .2 && item.at.y < .8));
    const all = corners.reduce((progress, item) => addLookPhoto(progress, item, "data:x"), startMintCheck());
    assert.equal(mintTop(corners, closeOpenQuestion(all)), 9);
    assert.equal(mintTop(corners, closeOpenQuestion(skipLook({ ...all, at: 3 }, corners[3]!))), 8);
    const { [corners[3]!.id]: _photo, ...three } = all.photos;
    assert.equal(mintTop(corners, closeOpenQuestion({ ...all, photos: three, answers: { [corners[3]!.id]: "no" }, followUps: { [corners[3]!.id]: [] } })), 8, "words never stand in for a corner's photo");
});
