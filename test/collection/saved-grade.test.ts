import { PHOTO_GRADES_SHOWN } from "../../shared/photo-grades.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { cardLine, displayName, filterGrades, renameTitle, type SavedGrade } from "../../shared/collection/saved-grade.ts";
import { addNoteLine, cleanNoteAnswers, toggleNoteLine } from "../../shared/scanner/grade-notes.ts";

const grade = (id: string, name: string, psa: number | null, gradedAt: string, extra: Partial<SavedGrade> = {}): SavedGrade => ({
    id, gradedAt, title: null, card: { name, number: "2/102", set: "Base Set" }, psa, cgc: psa, condition: "NM", thumbnailUrl: null, notes: null, answers: [], ...extra,
});
const list = [
    grade("a", "Blastoise", 7, "2026-12-21T10:00:00Z"),
    grade("b", "Dark Charizard", 8, "2026-12-20T10:00:00Z", { card: { name: "Dark Charizard", number: "4/82", set: "Team Rocket" } }),
    grade("c", "ninetales", null, "2026-12-18T10:00:00Z", { cgc: 5.5 }),
    grade("d", "Gyarados", 8, "2026-12-22T10:00:00Z", { title: "My first Gyarados" }),
];

test("my grades: newest first by default, highest grade, and name ignoring case", () => {
    assert.deepEqual(filterGrades(list, "", "newest").map(g => g.id), ["d", "a", "b", "c"]);
    assert.deepEqual(filterGrades(list, "", "highest").map(g => g.id), ["d", "b", "a", "c"]);
    assert.deepEqual(filterGrades(list, "", "name").map(g => g.id), ["a", "b", "d", "c"]);
});

test("my grades: search matches every word across name, title, set and number", () => {
    assert.deepEqual(filterGrades(list, "rocket", "newest").map(g => g.id), ["b"]);
    assert.deepEqual(filterGrades(list, "base 2/102", "newest").map(g => g.id), ["d", "a", "c"]);
    assert.deepEqual(filterGrades(list, "first gyarados", "newest").map(g => g.id), ["d"]);
    assert.deepEqual(filterGrades(list, "pikachu", "newest"), []);
    assert.equal(list[0]!.id, "a", "the input isn't reordered");
});

test("my grades: names and renames", () => {
    assert.equal(displayName(list[3]!), "My first Gyarados");
    assert.equal(displayName({ ...list[0]!, card: null }), "Unknown card");
    assert.equal(cardLine(list[1]!), "Team Rocket · 4/82");
    assert.deepEqual(renameTitle(list[0]!, "  Shop   copy "), { ok: true, title: "Shop copy" });
    assert.deepEqual(renameTitle(list[0]!, ""), { ok: true, title: null });
    assert.deepEqual(renameTitle(list[0]!, "Blastoise"), { ok: true, title: null });
    assert.equal(renameTitle(list[0]!, "x".repeat(81)).ok, false);
});

test("grade notes: tapping a chip again takes its line out and leaves the rest", () => {
    assert.equal(toggleNoteLine("", "Damage or dirt?"), "Damage or dirt?");
    assert.equal(toggleNoteLine("Bent corner\nDamage or dirt?\nSmall dent", "Damage or dirt?"), "Bent corner\nSmall dent");
    assert.equal(toggleNoteLine("Damage or dirt?", "Damage or dirt?"), "");
    assert.equal(toggleNoteLine("Top edge. Damage or dirt?", "Damage or dirt?"), "Top edge.");
});

test("grade notes: chips add a line once, and grader answers are cleaned", () => {
    assert.equal(addNoteLine("", "Damage or dirt?"), "Damage or dirt?");
    assert.equal(addNoteLine("Bent corner  ", "Damage or dirt?"), "Bent corner\nDamage or dirt?");
    assert.equal(addNoteLine("Damage or dirt?", "Damage or dirt?"), "Damage or dirt?");
    assert.equal(addNoteLine("x".repeat(495), "Damage or dirt?").length, 500);
    const answers = cleanNoteAnswers([
        { kind: "concern", said: " More scratching ", answer: "Counted.", changedGrade: true },
        { kind: "rant", said: "x", answer: "y", changedGrade: false },
        { kind: "question", said: "", answer: "y", changedGrade: false },
        "nope",
    ]);
    assert.deepEqual(answers, [{ kind: "concern", said: "More scratching", answer: "Counted.", changedGrade: true }]);
    assert.deepEqual(cleanNoteAnswers(null), []);
});

test("a search of grades reads their grade and condition too", () => {
    const grades = [grade("1", "", 8, "2026-12-20T10:00:00Z", { cgc: 8.5, condition: "NM", card: { name: "Charizard", number: "4/102", set: "Base Set" } }), grade("2", "", 6, "2026-12-21T10:00:00Z", { cgc: 6, condition: "LP", card: { name: "Charizard", number: "4/130", set: "Base Set 2" } })];
    const found = (query: string) => filterGrades(grades, query, "newest").map(({ id }) => id);
    assert.deepEqual(found(PHOTO_GRADES_SHOWN ? "charizard psa 8" : "charizard near mint"), ["1"]);
    assert.deepEqual(found(PHOTO_GRADES_SHOWN ? "cgc 8.5 near mint" : "near mint"), ["1"]);
    assert.deepEqual(found("lp"), ["2"]);
    assert.deepEqual(found("charizard base set"), ["1"], "Base Set isn't Base Set 2");
    assert.deepEqual(found("base set 2"), ["2"]);
    assert.deepEqual(found("charizard bas"), ["2", "1"]);
});
