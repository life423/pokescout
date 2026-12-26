import assert from "node:assert/strict";
import test from "node:test";
import { parseLabelViews } from "../../server/search/graded/certificate.ts";
import { gradeWordDisagrees, mentionsQualifier } from "../../server/search/graded/label-read.ts";
import { judgePhotoCheck, type PhotoCheckReading } from "../../server/search/graded/photo-check.ts";
import { prepareSlabReading, tidySlabAnswer } from "../../server/search/graded/slab-evidence.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { publicListingAnalysisBody } from "../../server/ai/text.ts";

test("a PSA grade word that belongs to another number is a doubt", () => {
    for (const [text, grade] of [["1999 POKEMON GAME CHARIZARD-HOLO EX 6", "6"], ["EX-MT 5", "5"], ["MEW NM – MT 9", "9"], ["NM-MT+ 8", "8"], ["GEM MT 9", "9"]] as const)
        assert.equal(gradeWordDisagrees([text], grade), true, text);
    for (const [text, grade] of [["EX 5", "5"], ["EX - MT 6", "6"], ["EX-MT+ 6.5", "6.5"], ["NM–MT+ 8.5", "8.5"], ["NM – MT + 8.5", "8.5"], ["GEM MT 10", "10"], ["VG-EX 4", "4"], ["PR 1", "1"], ["FR 1.5", "1.5"],
        // A card named EX, a label with no grade word, and rows run together.
        ["2004 POKEMON EX CHARIZARD EX MINT 9", "9"], ["1999 POKEMON GAME #4 PSA 6", "6"], ["CHARIZARD VG EX SERIES 3", "3"], ["EXEGGUTOR NM 7", "7"]] as const)
        assert.equal(gradeWordDisagrees([text], grade), false, text);
});

test("one label written down in two pieces is one label, and two slabs in one photo are not", () => {
    const view = (text: string, certificate: string | null = null, editionLine = "unreadable") => ({ photoIndex: 1, text, certificate, editionLine });
    assert.deepEqual(parseLabelViews([view("1999 POKEMON GAME CHARIZARD MINT 9", null, "blank"), view("PSA 12345678", "12345678")], 1),
        [{ photoIndex: 1, certificate: "12345678", text: "1999 POKEMON GAME CHARIZARD MINT 9 PSA 12345678", editionLine: "blank" }]);
    assert.equal(parseLabelViews([view("CHARIZARD MINT 9"), view("BLASTOISE MINT 9")], 1), null);
    assert.equal(parseLabelViews([view("PSA 12345678", "12345678"), view("PSA 87654321", "87654321")], 1), null);
});

const reading = (field: string, value: string, evidence = value) => ({ field, value, source: "photo", photoIndex: 1, evidence });

test("a plainly read slab survives doubts about side details, but not about its grade", () => {
    const features = { "artwork-shadow": { value: "unreadable", evidence: "Not applicable to this card layout.", photoIndices: [] },
        "front-layout": { value: "present", evidence: "Modern layout.", photoIndices: [1] } };
    const tidy = tidySlabAnswer({ observations: [reading("grade", "9"), reading("number", "049"), reading("edition", "No edition designation is visible on the card and the label line is unclear for this label ".padEnd(120, "."))],
        unreadableFields: ["number", "grade"], issues: [], printingAssessment: { release: "unknown", edition: null, confidence: "low", features } }) as any;
    assert.deepEqual(tidy.observations.map((item: { field: string }) => item.field), ["grade", "number"]);
    assert.deepEqual(tidy.unreadableFields, ["grade", "edition"]);
    assert.deepEqual(tidy.printingAssessment.observations.map((item: { feature: string }) => item.feature), ["front-layout"]);
    const words = prepareSlabReading({ observations: [reading("grade", "6"), reading("grade", "EX-MT")], issues: [] } as any, []);
    assert.deepEqual(words.observations.map(item => item.value), ["6"]);
});

test("a misread digit neither proves the requested slab nor rules it out", () => {
    const view = { photoIndex: 1, certificate: null, text: "PSA 1999 POKEMON GAME #4 CHARIZARD EX 6" };
    const grades = (text: string) => prepareSlabReading({ observations: [reading("grader", "PSA"), reading("grade", "6", "Label grade 6")], issues: [] } as any, [{ ...view, text }])
        .observations.filter(item => item.field === "grade").map(item => item.value);
    assert.deepEqual(grades(view.text), []);
    assert.deepEqual([...new Set(grades(view.text.replace("EX", "EX-MT")))], ["6"]);
});

test("a label called qualified is only turned down when a qualifier was read off it", () => {
    assert.equal(mentionsQualifier(["PSA 1999 POKEMON GAME #4 CHARIZARD PR 1 1ST EDITION", "PR is the qualifier"]), false);
    for (const text of ["PSA MINT 9 (OC)", "PSA MINT 9 OC", "PSA NM 7 (ST)", "PSA AUTHENTIC ALTERED", "PSA/DNA AUTO 10"]) assert.equal(mentionsQualifier([text]), true, text);
});

test("a lead photo that seems to show another grade asks for a second look only when it was plainly read", () => {
    const target = parseCardSearch({ name: "Blastoise", number: "2/102", set: "Base Set", grader: "PSA", grade: "9" });
    const look = (changes: Partial<PhotoCheckReading>, title = "Blastoise 2/102 PSA 9") => judgePhotoCheck({ holder: "slab", grader: "PSA", grade: "9", language: "english", anniversaryLogo: "absent",
        collectorNumber: "2/102", ...changes }, target, title);
    assert.deepEqual(look({ grader: "FSA" }, "Blastoise 2/102"), { plausible: true });
    assert.equal(look({ grader: "SGC" }, "Blastoise 2/102").plausible, false);
    assert.deepEqual(look({ grade: "MINT 8" }), { plausible: true, labelDoubt: true });
    assert.deepEqual(look({ grader: "CGC" }), { plausible: true, labelDoubt: true });
    for (const changes of [{}, { grader: "BGA" }, { grade: "unreadable" }]) assert.deepEqual(look(changes), { plausible: true });
});

test("the second look at a label goes to the stronger model", () => {
    const body = (closerLook?: string) => publicListingAnalysisBody({ schemaName: "listing_slab_label_v3", schema: {}, instructions: "Read.", images: [`data:image/jpeg;base64,${Buffer.from([255, 216, 255, 2]).toString("base64")}`],
        prompt: JSON.stringify({ listingId: "v1|120000000011|0", sourceFingerprint: "a".repeat(64), listingTitle: "Graded Pokemon card", itemSpecifics: {}, sellerCondition: "", conditionNotes: [],
            photoOrder: [1], analysisMode: "deep", analysisStage: "identity", ...(closerLook && { closerLook }) }) }) as any;
    assert.deepEqual([body().model, body().reasoning.effort], ["gpt-6-luna", "none"]);
    assert.deepEqual([body("slab-label").model, body("slab-label").reasoning.effort], ["gpt-6.2-sol", "low"]);
});
