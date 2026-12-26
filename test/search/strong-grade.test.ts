import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { SearchCostLimitError } from "../../server/ai/spending.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { confirmedCard, createStrongGrader, otherPhotos, sellerRulesOut, sellerSaysOutside, sellerSaysWithin, sellerWordsAllow, wholePair, withStrongGrade } from "../../server/search/strong-grade.ts";
import { normalizeSavedCondition } from "../../server/search/review-context.ts";
import type { ConditionAssessment, ListingReview } from "../../shared/listing-review.ts";
import { clearStampArea } from "./printing-fixture.ts";

const searchId = "a23e726a-0323-442a-bd36-e57d5bed6015", signal = new AbortController().signal;
const criteria = (condition = "any") => parseCardSearch({ name: "Pikachu", number: "58/102", set: "Base Set", grader: "raw", condition });
/** Every area seen, with one worn. The back is photo 1 and the front photo 2 in the listing; the grader's are in its own order. */
const reading = (condition: ConditionAssessment["condition"], grade: number, corners: "none-visible" | "minor" | "moderate" = "none-visible", front = 1, back = 2): ConditionAssessment => ({
    condition, grade, cgcGrade: grade + 0.5, summary: "Seen", confidence: "medium", coverage: { front: true, back: true, surface: true },
    findings: [{ area: "front", detail: "Clean front", severity: "none-visible", photoIndices: [front] }, { area: "back", detail: "Clean back", severity: "none-visible", photoIndices: [back] },
        { area: "surface", detail: "Clean foil", severity: "none-visible", photoIndices: [front] }, { area: "edges", detail: "Clean edges", severity: "none-visible", photoIndices: [front, back] },
        { area: "corners", detail: "Corners seen", severity: corners, photoIndices: [back] }] });
const checked = (assessment = reading("near-mint", 7, "minor", 2, 1)): ListingReview => ({ listingId: "v1|110000000001|0", checkedAt: "2026-12-23T20:00:00.000Z", sourceFingerprint: "f", verdict: "likely-match",
    identityStatus: "confirmed", analysisOutcome: "assessed", mode: "deep", reviewStage: "condition", conditionStatus: "complete", identityAnalysis: "full-photo-assessment", reviewStatus: "complete",
    printingAssessment: clearStampArea(), printingStatus: "not-required", summary: "", observations: [], warnings: [], remainingQuestions: [], unresolvedFields: [], limitations: "",
    photos: [{ index: 1, url: "back.jpg" }, { index: 2, url: "front.jpg" }], reviewedPhotoCount: 2, eligibleForComparison: true, conditionAssessment: assessment,
    refreshedTerms: { price: 20, shipping: 0, total: 20, shippingDestination: "60601", checkedAt: "2026-12-23T20:00:00.000Z", availability: "ACTIVE" } });
const says = (title: string, cardCondition: string | null = null, conditionNotes: string[] = []) => ({ title: "Pikachu 58/102 Base Set " + title, cardCondition, conditionNotes });

/** A strong grader for copies that show the searched number. */
const gradeWith = (deps: Parameters<typeof createStrongGrader>[0]) => createStrongGrader({ marks: async () => ({ number: "58/102", hp: null }), whole: async () => ({ front: [], back: [] }), ...deps });

test("the strong grade replaces the first one, up or down, and settles the searched condition again", () => {
    const outside = normalizeSavedCondition(criteria("near-mint"), checked(reading("lightly-played", 6, "moderate", 2, 1)));
    assert.equal(outside.eligibleForComparison, false);
    assert.ok(confirmedCard(outside, criteria("near-mint")), "a low first grade still leaves the card confirmed");
    const raised = withStrongGrade(outside, criteria("near-mint"), reading("near-mint", 8, "minor"), [2, 1]);
    assert.deepEqual([raised.strongGrade, raised.conditionAssessment!.grade, raised.eligibleForComparison, raised.warnings, raised.remainingQuestions], [true, 8, true, [], []]);
    assert.deepEqual(raised.conditionAssessment!.findings.map(item => item.photoIndices), [[2], [1], [2], [2, 1], [1]], "findings cite the listing's own photos");
    const lowered = withStrongGrade(checked(), criteria("near-mint"), reading("lightly-played", 5, "moderate"), [2, 1]);
    assert.deepEqual([lowered.conditionAssessment!.grade, lowered.eligibleForComparison], [5, false]);
    assert.equal(withStrongGrade(checked(), criteria(), reading("lightly-played", 5, "moderate"), [2, 1]).eligibleForComparison, true);
});

test("another open question keeps a copy unconfirmed", () => {
    const row = normalizeSavedCondition(criteria("near-mint"), checked(reading("lightly-played", 6, "moderate", 2, 1)));
    assert.equal(confirmedCard({ ...row, warnings: [...row.warnings, "Still unclear: set."], remainingQuestions: [...row.remainingQuestions!, "Still unclear: set."] }, criteria("near-mint")), false);
    assert.equal(confirmedCard({ ...checked(), verdict: "unclear" }, criteria()), false);
    assert.equal(confirmedCard(undefined, criteria()), false);
});

test("the front and back go to the grader in its order, once, and a failure leaves the first grade", async () => {
    const review = checked(), sent: string[][] = [], stored: ListingReview[] = [];
    const grader = (answer: () => unknown) => gradeWith({
        read: async () => ({ criteria: criteria(), review: stored.at(-1) ?? review }), save: async (_id, _criteria, value) => { stored.push(value); return value; },
        images: (async (urls: string[]) => { sent.push(urls); return urls.map(url => ({ url, dataUrl: "data:" + url })); }) as never,
        grade: (async (images: string[]) => { assert.deepEqual(images, ["data:front.jpg", "data:back.jpg"]); return answer(); }) as never });
    const ask = (answer: () => unknown) => grader(answer)(searchId, review.listingId, signal);
    assert.equal(await ask(() => { throw new Error("offline"); }), null);
    assert.equal(stored.length, 0);
    const graded = await ask(() => ({ status: "graded", assessment: reading("near-mint", 8, "minor") }));
    assert.equal(graded!.conditionAssessment!.grade, 8);
    assert.equal(await ask(assert.fail), graded, "a graded copy is not paid for again");
    assert.deepEqual(sent, [["front.jpg", "back.jpg"], ["front.jpg", "back.jpg"]]);
});

test("a strong grade outweighs the seller's condition words, but not named damage it didn't find", () => {
    const first = checked(), strong = { ...first, strongGrade: true };
    for (const words of [says("Damaged"), says("MP"), says("", null, ["Whitening on the back edges"])]) {
        assert.equal(sellerWordsAllow(words, first), false, words.title);
        assert.equal(sellerWordsAllow(words, strong), true, words.title);
    }
    for (const notes of [["Card has tape on back"], ["Seller description: small crease on the back"], ["Paper loss on the back"]]) assert.equal(sellerWordsAllow(says("", null, notes), strong), false, notes[0]);
});

test("only plain words from the seller put a copy outside the searched condition", () => {
    for (const [title, label, condition, outside] of [["Pikachu 58/102 MP", null, "near-mint", true], ["Pikachu 58/102 Holo", "Heavily played (Poor)", "near-mint", true], ["Pikachu Damaged", null, "exclude-damaged", true],
        ["Pikachu HP", null, "heavily-played", false], ["Pikachu 60 HP", null, "near-mint", false], ["Pikachu LP/MP", null, "near-mint", false], ["Pikachu 58/102", null, "near-mint", false], ["Pikachu Damaged", null, "any", false]] as const)
        assert.equal(sellerSaysOutside(title, label, { condition }), outside, `${title} ${label} ${condition}`);
});

test("only a word that no photo grade can outweigh keeps a copy from being checked at all", () => {
    for (const [title, label, condition, out] of [["Feraligatr 5/111 DMG", null, "near-mint", true], ["Feraligatr 5/111 HP", null, "lightly-played-or-better", true], ["Feraligatr 5/111", "Heavily played (Poor)", "near-mint", true],
        ["Feraligatr **MP to HP**", null, "near-mint", true], ["Feraligatr 5/111 MP", null, "near-mint", true], ["Feraligatr LP/HP", null, "near-mint", true], ["Feraligatr LP", null, "near-mint", true], ["Feraligatr Damaged", null, "exclude-damaged", true], ["Feraligatr creased", null, "near-mint", true], ["Feraligatr ink on back", null, "any", true],
        // The photos decide these.
        ["Feraligatr NM", null, "mint", true], ["Feraligatr NM", null, "near-mint", false], ["Feraligatr Mint", null, "mint", false], ["Feraligatr LP", null, "lightly-played-or-better", false], ["Feraligatr LP", null, "moderately-played", false], ["Feraligatr NM/LP", null, "near-mint", false], ["Feraligatr 5/111 HP 120", null, "near-mint", false], ["Feraligatr DMG", null, "any", false],
        ["Feraligatr HP", null, "exclude-damaged", false], ["Feraligatr MP/HP", null, "heavily-played", false], ["Feraligatr HP", null, "damaged", false], ["Feraligatr creased", null, "lightly-played-or-better", true], ["Feraligatr creased", null, "moderately-played-or-better", false],
        ["Feraligatr no creases", null, "near-mint", false], ["Feraligatr 5/111", null, "near-mint", false]] as const)
        assert.equal(sellerRulesOut(title, label, { condition }), out, `${title} ${label} ${condition}`);
});

test("the seller's title only says which copies are graded first in a search for one condition", () => {
    for (const [title, label, condition, within] of [["Nidoking 11/102 NM", null, "near-mint", true], ["Near Mint Nidoking 11/102", null, "mint", true],
        ["Nidoking 11/102 NM", null, "any", false], ["Nidoking 11/102 NM", null, "exclude-damaged", false], ["Nidoking 11/102", "Near mint or better", "near-mint", false],
        ["Nidoking 11/102 LP/NM", null, "near-mint", false], ["Nidoking 11/102 LP/NM", null, "lightly-played-or-better", true], ["Nidoking not near mint", null, "near-mint", false],
        ["Nidoking 11/102 NM creased", null, "near-mint", false], ["Nidoking LP", null, "lightly-played", true], ["Nidoking NM", null, "lightly-played", false],
        ["Nidoking 90 HP", null, "heavily-played", false], ["Nidoking Damaged", null, "damaged", true]] as const)
        assert.equal(sellerSaysWithin(title, label, { condition }), within, `${title} ${label} ${condition}`);
    for (const [title, condition, outside] of [["Nidoking CREASED 11/102", "near-mint", true], ["Nidoking CREASED 11/102", "any", false],
        ["Nidoking CREASED 11/102", "damaged", false], ["Nidoking no creases NM", "near-mint", false]] as const)
        assert.equal(sellerSaysOutside(title, null, { condition }), outside, `${title} ${condition}`);
});

test("a 9 with one trace of wear stays a 9, and a grade that fails the final check is never replaced with another", () => {
    // Nidoking 11/102, December 23: the cheapest near mint copy lost its grade, because a Mint copy needed spotless corners.
    const nine = reading("mint", 9); nine.findings = nine.findings.map(item => item.area === "corners" ? { ...item, severity: "trace" as never } : item);
    const kept = withStrongGrade(checked(), criteria("near-mint"), nine, [2, 1]);
    assert.deepEqual([kept.conditionAssessment!.grade, kept.conditionAssessment!.cgcGrade, kept.conditionAssessment!.condition, kept.eligibleForComparison], [9, 9.5, "mint", true]);
    const hidden = { ...nine, findings: nine.findings.filter(item => item.area !== "edges") };
    assert.equal(withStrongGrade(checked(), criteria("near-mint"), hidden, [2, 1]).conditionAssessment!.grade, null, "edges never described");
    assert.equal(withStrongGrade(checked(), criteria("near-mint"), reading("mint", 9), [2, 1]).conditionAssessment!.grade, 9);
});

test("the reason behind a near mint grade never calls the card lightly played", () => {
    // Gengar 5/62, December 24: a PSA 8 pick labeled Near mint gave this as its reason.
    const eight = reading("lightly-played", 8, "minor"), seen = "Light whitening along the front bottom edge and a small touch of wear at one back corner support ";
    eight.summary = seen + "Lightly Played."; eight.findings[4]!.detail = eight.summary;
    const { condition, grade, summary, findings } = withStrongGrade(checked(), criteria(), eight, [2, 1]).conditionAssessment!;
    assert.deepEqual([condition, grade, summary, findings[4]!.detail], ["near-mint", 8, seen + "Near Mint.", seen + "Near Mint."]);
});

test("photos the strong grader can't use are replaced by the listing's others once", async () => {
    const two = checked(), photos = [...two.photos, { index: 3, url: "back-2.jpg" }, { index: 4, url: "corner.jpg" }], more = { ...two, photos, reviewedPhotoCount: 4,
        conditionAssessment: { ...two.conditionAssessment!, findings: [...two.conditionAssessment!.findings, { area: "back" as const, detail: "Second view", severity: "none-visible" as const, photoIndices: [3] }] } };
    const asks = (role: string, ...problems: string[]) => ({ role, problems });
    // The front is photo 2 and the back photo 1.
    assert.deepEqual(otherPhotos(more, [2, 1], asks("back", "blurry")), [2, 3], "another photo of the same side");
    assert.deepEqual(otherPhotos(more, [2, 1], asks("front", "cropped")), [2, 1, 3, 4], "no other front, so the rest go along");
    assert.deepEqual(otherPhotos(more, [2, 1], asks("front", "wrong-side")), [3, 1]);
    assert.deepEqual(otherPhotos(two, [2, 1], asks("front", "wrong-side")), [1, 2]);
    assert.equal(otherPhotos(two, [2, 1], asks("front", "cropped")), null);
    const sent: string[][] = [];
    const grader = (review: ListingReview, last: unknown) => gradeWith({ read: async () => ({ criteria: criteria(), review }), save: async (_id, _criteria, value) => value,
        images: (async (urls: string[]) => { sent.push(urls); return urls.map(url => ({ url, dataUrl: url })); }) as never,
        grade: (async () => sent.length % 2 ? { status: "retake", retake: asks("back", "blurry"), assessment: null } : last) as never })(searchId, review.listingId, signal);
    const graded = await grader(more, { status: "graded", assessment: reading("near-mint", 8, "minor") });
    assert.equal(graded!.conditionAssessment!.grade, 8);
    assert.deepEqual(graded!.conditionAssessment!.findings.find(item => item.area === "back")!.photoIndices, [3], "findings cite the photo that was used");
    assert.equal((await grader(more, { status: "retake", retake: asks("back", "blurry"), assessment: null }))!.cautiousGrade, true);
    assert.deepEqual(sent, [["front.jpg", "back.jpg"], ["front.jpg", "back-2.jpg"], ["front.jpg", "back-2.jpg", "back.jpg", "corner.jpg"], ["front.jpg", "back.jpg"], ["front.jpg", "back-2.jpg"]],
        "only a near mint grade gets a third look");
});

test("a close-up sent as the back is replaced by the whole back, and never becomes a grade", async () => {
    // Abra 43/102, December 26: photo 6 was the whole back. The full check took it for a front, so the grader was sent the close-ups
    // 7 and 8, called both cropped, and the copy ended as a 4. From photos 1 and 6 it is an 8.
    const listed = checked(reading("near-mint", 6, "minor", 1, 7)), findings = listed.conditionAssessment!.findings;
    findings[0]!.photoIndices = [1, 2, 3, 4, 5, 6]; findings[1]!.photoIndices = [7, 8, 9, 10];
    const abra = { ...listed, photos: Array.from({ length: 10 }, (_, at) => ({ index: at + 1, url: `${at + 1}.jpg` })), reviewedPhotoCount: 10 };
    const cropped = { status: "retake", retake: { role: "back", problems: ["cropped"], photo: 2, advice: "" }, assessment: null };
    const run = async (whole: () => Promise<{ front: number[]; back: number[] }>, review: ListingReview = abra) => {
        const sent: string[] = []; let looks = 0;
        const result = await gradeWith({ whole: () => { looks++; return whole(); }, read: async () => ({ criteria: criteria(), review }), save: async (_id, _criteria, value) => value,
            images: (async (urls: string[]) => urls.map(url => ({ url, dataUrl: url }))) as never,
            grade: (async (images: string[]) => { sent.push(images.map(url => url.replace(".jpg", "")).join(" ")); return images[1] === "6.jpg" ? { status: "graded", assessment: reading("near-mint", 8, "minor") } : cropped; }) as never })(searchId, review.listingId, signal);
        return { sent, looks, result };
    };
    const right = await run(async () => ({ front: [1], back: [6] }));
    assert.deepEqual(right.sent.slice(0, 2), ["1 7", "1 6"], "the whole back is tried next");
    assert.deepEqual([right.sent.length, right.sent[2]!.slice(0, 4), right.sent[2]!.split(" ").length], [3, "1 6 ", 10], "then all the photos, with those two first");
    assert.deepEqual([right.looks, right.result!.conditionAssessment!.grade, right.result!.cautiousGrade], [1, 8, undefined]);
    // The look failed and the grader still has no whole back: that says nothing about the card, so it gets no grade from it.
    const lost = await run(async () => { throw new Error("offline"); });
    assert.deepEqual([lost.sent, lost.result], [["1 7", "1 8"], null]);
    // No photo shows the whole back: the copy stays, as the best its photos prove.
    assert.equal((await run(async () => ({ front: [1], back: [] }))).result!.cautiousGrade, true);
    // A pair that is graded, or a listing with nothing else to show, pays for no such look.
    const settled = { ...abra, strongGradePhotos: [1, 6] };
    assert.equal((await run(assert.fail as never, settled)).looks, 0);
    assert.equal((await run(assert.fail as never)).looks, 1);
    assert.equal((await run(assert.fail as never, checked())).looks, 0);
});

test("the whole front and back replace only what was wrong with the pair", () => {
    const asks = (role: string) => ({ role });
    assert.deepEqual(wholePair({ front: [1], back: [6] }, [1, 7], asks("back")), [1, 6]);
    assert.deepEqual(wholePair({ front: [2], back: [1] }, [1, 2], asks("front")), [2, 1], "swapped sides");
    assert.deepEqual(wholePair({ front: [1, 4], back: [2] }, [1, 2], asks("front")), [4, 2], "a blurry whole front gives way to another whole one");
    assert.deepEqual(wholePair({ front: [1, 4], back: [6] }, [1, 7], asks("back")), [1, 6], "the good front stays");
    assert.equal(wholePair({ front: [1], back: [2] }, [1, 2], asks("back")), null, "nothing better");
    assert.equal(wholePair({ front: [1], back: [] }, [1, 2], asks("back")), null);
});

test("a seller's Heavily played lowers the first and the strong grade, and the app's own grade is kept", () => {
    const listed = { ...checked(), listingSnapshot: { title: "Pikachu 58/102 Base Set", condition: "Heavily played (Poor)" } as ListingReview["listingSnapshot"] };
    const first = normalizeSavedCondition(criteria(), listed);
    assert.deepEqual([first.conditionAssessment!.condition, first.conditionAssessment!.grade, first.photoAssessment!.condition, first.photoAssessment!.grade], ["heavily-played", 4, "near-mint", 7]);
    assert.equal(first.eligibleForComparison, true, "it stays in a search for any condition");
    assert.deepEqual(normalizeSavedCondition(criteria(), first), first, "reading it again changes nothing");
    const strong = withStrongGrade(first, criteria(), reading("near-mint", 8, "minor"), [2, 1]);
    assert.deepEqual([strong.conditionAssessment!.grade, strong.photoAssessment!.grade], [4, 8]);
    assert.equal(withStrongGrade(first, criteria(), reading("heavily-played", 3, "moderate"), [2, 1]).photoAssessment, undefined, "an old photo grade never stays beside a new one");
    const nearMint = normalizeSavedCondition(criteria("near-mint"), listed);
    assert.equal(nearMint.eligibleForComparison, false);
    assert.ok(confirmedCard(nearMint, criteria("near-mint")), "still the right card");
});

test("a front and back cut inside the card's border can't earn near mint, unless another photo shows the corners", async () => {
    const photo = async (color: string, size = 1) => "data:image/png;base64," + (await sharp({ create: { width: 315 * size, height: 440, channels: 3, background: color } }).png().toBuffer()).toString("base64");
    const pixels: Record<string, string> = { "front.jpg": await photo("#f2cf3a"), "back.jpg": await photo("#2b3a86"), "whole.jpg": await photo("#5b4632", 2) };
    const grade = async (review: ListingReview) => {
        const sent: number[] = [];
        const result = await gradeWith({ read: async () => ({ criteria: criteria(), review }), save: async (_id, _criteria, value) => value,
            images: (async (urls: string[]) => urls.map(url => ({ url, dataUrl: pixels[url]! }))) as never,
            grade: (async (images: string[]) => { sent.push(images.length); return { status: "graded", assessment: reading("mint", 9) }; }) as never })(searchId, review.listingId, signal);
        return [sent, result!.conditionAssessment!.condition, result!.conditionAssessment!.grade, result!.eligibleForComparison];
    };
    assert.deepEqual(await grade(checked()), [[2], "moderately-played", 4, true], "the copy stays, as the best its photos prove");
    const more = { ...checked(), photos: [...checked().photos, { index: 3, url: "whole.jpg" }], reviewedPhotoCount: 3 };
    assert.deepEqual(await grade(more), [[3], "mint", 9, true], "one paid grade, with the photo that shows the corners");
});

test("a copy that looks near mint from its front and back is graded again from all its photos", async () => {
    // Blaine's Arcanine 1/132, December 24: a line across the back border was called "visible from one angle only", because the
    // grader never saw the close-ups that show it too. The copy became the best pick as a PSA 8.
    const many = { ...checked(), photos: [...checked().photos, ...[3, 4, 5].map(index => ({ index, url: `close-${index}.jpg` }))], reviewedPhotoCount: 5 };
    const creased = reading("damaged", 3);
    creased.findings[1] = { area: "back", detail: "A crease crosses the bottom border in both views.", severity: "major", photoIndices: [2, 4] };
    const run = async (review: ListingReview, first: unknown, second: () => unknown = assert.fail) => {
        const sent: string[][] = [];
        const result = await gradeWith({ read: async () => ({ criteria: criteria(), review }), save: async (_id, _criteria, value) => value,
            images: (async (urls: string[]) => urls.map(url => ({ url, dataUrl: url }))) as never,
            grade: (async (images: string[]) => { sent.push(images); return sent.length === 1 ? first : second(); }) as never })(searchId, review.listingId, signal);
        return { sent, result };
    };
    const clean = { status: "graded", assessment: reading("near-mint", 8, "minor") };
    const { sent, result } = await run(many, clean, () => ({ status: "graded", assessment: creased }));
    assert.deepEqual(sent, [["front.jpg", "back.jpg"], ["front.jpg", "back.jpg", "close-3.jpg", "close-4.jpg", "close-5.jpg"]]);
    assert.deepEqual([result!.conditionAssessment!.condition, result!.conditionAssessment!.grade], ["damaged", 3]);
    assert.deepEqual(result!.conditionAssessment!.findings[1]!.photoIndices, [1, 4], "findings cite the listing's own photos");
    // That copy's first "back" was a tilted front, so its near mint grade came from the retry with another back photo.
    const answers = [clean, { status: "graded", assessment: creased }], twoBacks = { ...many, conditionAssessment: { ...many.conditionAssessment!,
        findings: many.conditionAssessment!.findings.map(item => item.area === "back" ? { ...item, photoIndices: [1, 4] } : item) } };
    const retried = await run(twoBacks, { status: "retake", retake: { role: "back", problems: ["wrong-side"] }, assessment: null }, () => answers.shift());
    assert.deepEqual(retried.sent, [["front.jpg", "back.jpg"], ["front.jpg", "close-4.jpg"], ["front.jpg", "close-4.jpg", "back.jpg", "close-3.jpg", "close-5.jpg"]]);
    assert.equal(retried.result!.conditionAssessment!.grade, 3);
    // Nothing more to see, or already worn: one paid look.
    assert.equal((await run(checked(), clean)).sent.length, 1);
    assert.equal((await run(many, { status: "graded", assessment: reading("lightly-played", 6, "moderate") })).sent.length, 1);
    // Better than the first check, which saw wear in a photo the grader wasn't sent: look at that one, or keep the first grade.
    const worse = reading("moderately-played", 4, "moderate", 2, 1); worse.findings[4]!.photoIndices = [5];
    const worn = { ...many, conditionAssessment: worse }, six = { status: "graded", assessment: reading("lightly-played", 6, "moderate") };
    const raised = await run(worn, six, () => six);
    assert.deepEqual(raised.sent[1], ["front.jpg", "back.jpg", "close-5.jpg", "close-3.jpg", "close-4.jpg"]);
    assert.equal(raised.result!.conditionAssessment!.grade, 6);
    const unproven = (await run(worn, six, () => ({ status: "retake", retake: null, assessment: null }))).result!;
    assert.deepEqual([unproven.cautiousGrade, unproven.conditionAssessment!.grade], [true, 3], "it counts for less than the first check gave it");
    assert.equal((await run(worn, { status: "graded", assessment: reading("heavily-played", 3, "moderate") })).sent.length, 1, "a lower grade needs no second look");
    // A second look that fails or gives no grade leaves the first one, when it had seen the wear.
    for (const second of [() => ({ status: "retake", retake: null, assessment: null }), () => { throw new Error("offline"); }])
        assert.equal((await run(many, clean, second)).result!.conditionAssessment!.grade, 8);
});

test("a reverse holo sold as the holo is another card, when the card is sold as both", async () => {
    // Mewtwo 20/165, December 25: the reverse holo became the first pick in a search for the holo.
    const listed = { ...checked(), observations: [{ field: "finish", value: "holo", source: "photo", photoIndex: 1, evidence: "Reflective foil visible in artwork", relation: "supports" }] } as ListingReview;
    const run = async (seen: "holo" | "reverse-holo" | null | Error, finish: "holo" | "reverse-holo" | "any" = "holo", finishes = ["holo", "reverse-holo"]) => {
        const looked: string[] = [], wanted = { ...criteria(), finish };
        const result = await gradeWith({ read: async () => ({ criteria: wanted, review: listed }), save: async (_id, _criteria, value) => value,
            images: (async (urls: string[]) => urls.map(url => ({ url, dataUrl: url }))) as never, printing: async () => ({ set: "Expedition Base Set", finishes }) as never,
            foil: async url => { looked.push(url); if (seen instanceof Error) throw seen; return seen; },
            grade: (async () => ({ status: "graded", card: { name: "Pikachu", number: "58/102", set: null }, assessment: reading("lightly-played", 6, "moderate") })) as never })(searchId, listed.listingId, signal);
        return { looked: looked.length > 0, triage: result!.identityTriage === "rejected", eligible: result!.eligibleForComparison, graded: result!.strongGrade === true, finish: result!.observations[0]!.value };
    };
    const kept = { triage: false, eligible: true, graded: true, finish: "holo" };
    assert.deepEqual(await run("reverse-holo"), { looked: true, triage: true, eligible: false, graded: false, finish: "reverse-holo" });
    assert.deepEqual(await run("holo"), { looked: true, ...kept });
    assert.deepEqual(await run(null), { looked: true, ...kept }, "a photo in flat light says nothing against the copy");
    assert.deepEqual(await run(new Error("offline")), { looked: true, ...kept }, "the grade is paid for and stands");
    assert.deepEqual(await run("reverse-holo", "holo", ["holo"]), { looked: false, ...kept }, "a card sold only as a holo needs no look");
    assert.deepEqual(await run("reverse-holo", "any"), { looked: false, ...kept });
});

test("an ordinary card that passed as its reverse holo is another card", async () => {
    // Snorlax 143/165, December 26: a plain copy, read as foil from a bright scan, became the first pick in a search for the reverse holo.
    const listed = { ...checked(), observations: [{ field: "finish", value: "reverse-holo", source: "photo", photoIndex: 1, evidence: "Foil pattern visible across card face", relation: "supports" }] } as ListingReview;
    const run = async (plain: boolean | null | Error, finish: "reverse-holo" | "non-holo" | "holo" = "reverse-holo", finishes = ["reverse-holo", "non-holo"]) => {
        const looked: string[] = [], result = await gradeWith({ read: async () => ({ criteria: { ...criteria(), finish }, review: { ...listed, observations: listed.observations.map(item => ({ ...item, value: finish })) } }), save: async (_id, _criteria, value) => value,
            images: (async (urls: string[]) => urls.map(url => ({ url, dataUrl: url }))) as never, printing: async () => ({ set: "SV: Scarlet & Violet 151", finishes }) as never,
            foil: async () => { looked.push("foil"); return null; }, plain: async () => { looked.push("plain"); if (plain instanceof Error) throw plain; return plain; },
            grade: (async () => ({ status: "graded", card: { name: "Pikachu", number: "58/102", set: null }, assessment: reading("lightly-played", 6, "moderate") })) as never })(searchId, listed.listingId, signal);
        return [looked[0] ?? null, result!.identityTriage === "rejected" ? result!.observations[0]!.value : result!.strongGrade === true];
    };
    assert.deepEqual(await run(true), ["plain", "non-holo"]);
    assert.deepEqual(await run(false), ["plain", true]);
    assert.deepEqual(await run(null), ["plain", true], "an unclear photo says nothing against the copy");
    assert.deepEqual(await run(new Error("offline")), ["plain", true]);
    assert.deepEqual(await run(true, "reverse-holo", ["holo", "reverse-holo"]), ["foil", true], "the pair of foils keeps its own look");
    assert.deepEqual(await run(true, "non-holo"), [null, true]);
    assert.deepEqual(await run(true, "reverse-holo", ["reverse-holo"]), [null, true]);
});

test("an older set's own mark tells its reverse holo from the ordinary card and the holo", async () => {
    // Pikachu 74/112, December 26: three of four picks for the reverse holo were ordinary cards.
    const listed = { ...checked(), observations: [{ field: "finish", value: "reverse-holo", source: "photo", photoIndex: 1, evidence: "Foil pattern across card", relation: "supports" }] } as ListingReview;
    const run = async (reverse: boolean | null, { number = "74/112", set = "FireRed & LeafGreen", finish = "reverse-holo", finishes = ["reverse-holo", "non-holo"] } = {}) => {
        const looked: string[] = [], result = await createStrongGrader({ marks: async () => ({ number: number, hp: null }), read: async () => ({ criteria: { ...criteria(), number, set, finish: finish as "holo" }, review: { ...listed, observations: listed.observations.map(item => ({ ...item, value: finish })), resolvedIdentity: listed.resolvedIdentity?.filter(item => !["number", "set"].includes(item.field)) } }), save: async (_id, _criteria, value) => value,
            images: (async (urls: string[]) => urls.map(url => ({ url, dataUrl: url }))) as never, printing: async () => ({ set, finishes }) as never,
            foil: async () => { looked.push("foil"); return null; }, plain: async () => { looked.push("plain"); return true; }, mark: async (_url, mark) => { looked.push(mark); return reverse; },
            grade: (async () => ({ status: "graded", card: { name: "Pikachu", number, set: null }, assessment: reading("lightly-played", 6, "moderate") })) as never })(searchId, listed.listingId, signal);
        return [looked[0], result!.identityTriage === "rejected" ? result!.observations[0]!.value : result!.strongGrade === true];
    };
    assert.deepEqual(await run(false), ["symbols", "non-holo"]);
    assert.deepEqual(await run(true), ["symbols", true]);
    assert.deepEqual(await run(null), ["symbols", true], "an unclear photo says nothing against the copy");
    const deoxys = { number: "4/107", set: "Deoxys", finishes: ["holo", "reverse-holo"] };
    assert.deepEqual(await run(false, deoxys), ["stamp", "holo"]);
    assert.deepEqual(await run(true, { ...deoxys, finish: "holo" }), ["stamp", "reverse-holo"]);
    assert.deepEqual(await run(false, { ...deoxys, finish: "holo" }), ["stamp", true]);
    assert.deepEqual(await run(false, { number: "124/165", set: "Expedition Base Set" }), ["strips", "non-holo"]);
});

test("the listing's first photo is asked for the mark too when the notes name only another front", async () => {
    // Pikachu 74/112, December 26: the first photo showed the foil, but only the second one was asked about and hid it.
    const asked: string[] = [], base = checked(reading("lightly-played", 6, "moderate", 2, 3)), listed = { ...base, photos: ["first.jpg", "second.jpg", "back.jpg"].map((url, index) => ({ index: index + 1, url })), reviewedPhotoCount: 3,
        resolvedIdentity: base.resolvedIdentity?.filter(item => !["number", "set"].includes(item.field)),
        observations: [{ field: "finish", value: "reverse-holo", source: "photo", photoIndex: 2, evidence: "Foil", relation: "supports" }] } as ListingReview;
    const number = "74/112", set = "FireRed & LeafGreen";
    const result = await createStrongGrader({ marks: async () => ({ number: number, hp: null }), read: async () => ({ criteria: { ...criteria(), number, set, finish: "reverse-holo" }, review: listed }), save: async (_id, _criteria, value) => value,
        images: (async (urls: string[]) => urls.map(url => ({ url, dataUrl: url }))) as never, printing: async () => ({ set, finishes: ["reverse-holo", "non-holo"] }) as never,
        mark: async url => { asked.push(url); return url === "first.jpg"; },
        grade: (async () => ({ status: "graded", card: { name: "Pikachu", number, set: null }, assessment: reading("lightly-played", 6, "moderate") })) as never })(searchId, listed.listingId, signal);
    assert.deepEqual([asked, result!.strongGrade], [["second.jpg", "first.jpg"], true]);
});

test("a copy with another HP than the searched card is another card, though its blurred number was guessed right", async () => {
    // Mewtwo 10/102, December 26: a 2016 reprint with 130 HP led an auction search. All three looks "read" 10/102 from a blur.
    const run = async (title: string, read: Record<string, number | null>, { number = null as string | null, hp = 60, blurred = false, corner = "corner.jpg", enlarged = "58/102" as string | null } = {}) => {
        const base = checked(), feet = ["expansion-symbol", "copyright-line"];
        const listed = { ...base, listingSnapshot: { ...base.listingSnapshot, title }, photos: [...base.photos, { index: 3, url: corner }], reviewedPhotoCount: 3,
            observations: [{ field: "number", value: "58/102", source: "photo", photoIndex: 3, evidence: "58/102", relation: "supports" }],
            ...(blurred && { printingAssessment: { ...base.printingAssessment, observations: [...(base.printingAssessment?.observations ?? []).filter(item => !feet.includes(item.feature)), ...feet.map(feature => ({ feature, value: "unreadable", photoIndices: [1], evidence: "Too blurred." }))] } }) } as unknown as ListingReview;
        const result = await createStrongGrader({ read: async () => ({ criteria: criteria(), review: listed }), save: async (_id, _criteria, value) => value,
            images: (async (urls: string[]) => urls.map(url => ({ url, dataUrl: url }))) as never, marks: async url => ({ number: enlarged, hp: read[url] ?? null }),
            printing: async () => ({ set: "Base Set", finishes: ["non-holo"], ...(hp && { hp }) }) as never,
            grade: (async () => ({ status: "graded", card: { name: "Pikachu", number, set: null }, assessment: reading("lightly-played", 6, "moderate") })) as never })(searchId, listed.listingId, signal);
        return result && (result.identityTriage === "rejected" ? result.summary : "kept");
    };
    assert.equal(await run("Pikachu 58/102 Base Set 130 HP", { "front.jpg": 130 }), "The card in the photo has 130 HP, and this card has 60.");
    assert.equal(await run("Pikachu 58/102 Base Set HP 130", { "front.jpg": 130 }), "The card in the photo has 130 HP, and this card has 60.");
    assert.equal(await run("Pikachu 58/102 Base Set", { "front.jpg": 130 }), null, "one reading alone leaves it unproven");
    assert.equal(await run("Pikachu 58/102 Base Set", { "front.jpg": 120, "corner.jpg": 130 }, { enlarged: null }), null, "two readings that differ prove nothing");
    assert.equal(await run("Pikachu 58/102 Base Set", { "front.jpg": 130, "corner.jpg": 130 }, { enlarged: null }), "The card in the photo has 130 HP, and this card has 60.");
    assert.equal(await run("Pikachu 58/102 Base Set", { "front.jpg": 130, "corner.jpg": 130 }, { enlarged: null, corner: "front.jpg" }), null, "the same photo listed twice is one reading");
    assert.equal(await run("Pikachu 58/102 Base Set 130 HP", { "front.jpg": 60 }), "kept", "a careless title says nothing against the card");
    assert.equal(await run("Pikachu 58/102 Base Set 130 HP", {}), "kept");
    assert.equal(await run("Pikachu 58/102 Base Set 130 HP", { "front.jpg": 130 }, { hp: 0 }), "kept", "the catalog has no HP for it");
    assert.equal(await run("Pikachu 58/102 Base Set 130 HP", { "front.jpg": 130 }, { number: "58/102" }), "kept", "the grader read the number without the title");
    // Terapagos ex 170/142, December 26: a gold copy with other artwork, blurred, passed on its title's number.
    assert.equal(await run("Pikachu 58/102 Base Set", {}, { blurred: true, enlarged: null }), null);
    assert.equal(await run("Pikachu 58/102 Base Set", {}, { blurred: true }), "kept", "enlarged, the number can be read");
    assert.equal(await run("Pikachu 58/102 Base Set", {}, { blurred: true, enlarged: "58" }), null, "a bare 58 can be another card's");
    assert.equal(await run("Pikachu 58/102 Base Set", {}, { enlarged: null }), "kept", "only the number is hidden");
});

test("a copy whose printed number isn't the searched one is another card, whatever the seller and the first check say", async () => {
    // Jolteon 4/64, December 24: an ordinary 20/64 sold as the holo 4/64 became the best deal. The full check had repeated the title's number.
    const original = { ...checked(), photos: [...checked().photos, { index: 3, url: "corner.jpg" }], reviewedPhotoCount: 3,
        observations: [{ field: "number", value: "58/102", source: "photo", photoIndex: 3, evidence: "58/102", relation: "supports" }] } as ListingReview;
    const run = async (read: string | null, enlarged: Record<string, string | null> = {}, listed: ListingReview = original, noSuchCard = "") => {
        const looked: string[] = [];
        const result = await createStrongGrader({ read: async () => ({ criteria: criteria(), review: listed }), save: async (_id, _criteria, value) => value,
            images: (async (urls: string[]) => urls.map(url => ({ url, dataUrl: url }))) as never,
            marks: async url => { looked.push(url); return { number: enlarged[url] ?? null, hp: null }; }, printing: async (_name, number) => number === noSuchCard ? undefined : { set: "Base Set", finishes: ["non-holo"] } as never,
            grade: (async () => ({ status: "graded", card: { name: "Pikachu", number: read, set: null }, assessment: reading("lightly-played", 6, "moderate") })) as never })(searchId, listed.listingId, signal);
        if (!result) return { looked, right: null };
        return { looked, right: confirmedCard(result!, criteria()), graded: result!.strongGrade === true, triage: result!.identityTriage, summary: result!.summary, number: result!.observations[0]!.value };
    };
    for (const read of ["58/102", "058/102", "58"]) {
        const { looked, right, graded } = await run(read);
        assert.deepEqual([looked, right, graded], [[], true, true], `${read} agrees, so nothing more is paid for`);
    }
    // Sabrina's Gengar 14/132, December 24: one enlarged reading overruled the grader, and a 29/132 became a pick.
    const tied = await run("53/102", { "front.jpg": "58/102" });
    assert.deepEqual([tied.looked, tied.right, tied.number], [["front.jpg", "corner.jpg"], false, "53/102"], "one reading each doesn't put it back");
    const kept = await run("53/102", { "front.jpg": "58/102", "corner.jpg": "58/102" });
    assert.deepEqual([kept.right, kept.graded], [true, true], "two enlarged photos outweigh one misreading");
    assert.equal((await run("22", { "front.jpg": "58", "corner.jpg": "58" })).right, false, "a number without its total is no proof");
    const other = await run("60/64", { "corner.jpg": "60/64" });
    assert.deepEqual([other.looked, other.right, other.graded, other.triage, other.number], [["front.jpg", "corner.jpg"], false, false, "rejected", "60/64"], "the next photo of the front is tried");
    assert.match(other.summary, /60\/64/);
    assert.equal((await run("60/64")).right, false, "no enlarged photo takes the other number back");
    assert.equal((await run(null, { "corner.jpg": "60/64" })).right, false);
    // Mewtwo ex 101/109, December 26: dark print on dark purple, read once as 006/165.
    assert.deepEqual(Object.values(await run(null, { "front.jpg": "006/165" }, original, "006/165")).slice(1, 3), [true, true], "one reading of a number no card of this name has");
    assert.equal((await run("006/165", { "front.jpg": "006/165" }, original, "006/165")).right, false, "the grader read it too");
    assert.equal((await run(null)).right, true, "a number too small to read says nothing against the copy");
    assert.equal((await run(null, { "front.jpg": "58/102" })).right, true);
    // The catalog settled its finish or set by that number, so somebody has to read it without the title.
    const finish = { ...original, observations: [...original.observations, { field: "finish", value: "non-holo", source: "photo", photoIndex: 1, evidence: "No foil", relation: "inconclusive", supersededByCatalog: true }] } as ListingReview;
    const set = { ...original, resolvedIdentity: [...(original.resolvedIdentity ?? []).filter(item => item.field !== "set"), { field: "set", value: "Base Set", source: "catalog", photoIndices: [1], evidence: "Catalog", sellerCorrections: ["Set: Jungle"] }] } as ListingReview;
    for (const assumed of [finish, set]) {
        assert.equal((await run(null, {}, assumed)).right, null, "no grade while nobody can read the number");
        assert.equal((await run(null, { "front.jpg": "58/102" }, assumed)).right, true);
        assert.equal((await run("58/102", {}, assumed)).right, true);
    }
});

test("a graded copy is graded again from all its photos when asked, once", async () => {
    const close = [3, 4].map(index => ({ index, url: `close-${index}.jpg` })), first = { ...checked(), photos: [...checked().photos, ...close], reviewedPhotoCount: 4 };
    let saved: ListingReview = first;
    const sent: string[][] = [];
    const deps = (answers: ConditionAssessment[]) => ({ marks: async () => ({ number: "58/102", hp: null }), read: async () => ({ criteria: criteria(), review: saved }), save: async (_id: string, _criteria: unknown, value: ListingReview) => saved = value,
        images: (async (urls: string[]) => urls.map(url => ({ url, dataUrl: url }))) as never,
        grade: (async (images: string[]) => { sent.push(images); return { status: "graded", card: { name: "Pikachu", number: "58/102", set: null }, assessment: answers.shift() ?? assert.fail() }; }) as never });
    const four = reading("moderately-played", 4, "moderate"), creased = reading("damaged", 3);
    creased.findings[0] = { area: "front", detail: "A crease crosses the top border.", severity: "major", photoIndices: [1, 3] };
    await createStrongGrader(deps([four]))(searchId, first.listingId, signal);
    assert.deepEqual([sent.length, saved.strongGradePhotos, saved.conditionAssessment!.grade], [1, [2, 1], 4]);
    // An extra photo that only makes the grader less sure changes nothing.
    assert.equal(await createStrongGrader(deps([four, { ...four, confidence: "low" }]), true)(searchId, first.listingId, signal), null);
    assert.equal(saved.conditionAssessment!.confidence, "medium");
    const again = await createStrongGrader(deps([four, creased]), true)(searchId, first.listingId, signal);
    assert.deepEqual(sent.at(-1), ["front.jpg", "back.jpg", "close-3.jpg", "close-4.jpg"]);
    assert.deepEqual([again!.conditionAssessment!.condition, again!.conditionAssessment!.grade, again!.strongGradePhotos], ["damaged", 3, [2, 1, 3, 4]]);
    const looks = sent.length;
    assert.equal(await createStrongGrader(deps([]), true)(searchId, first.listingId, signal), saved);
    assert.equal(sent.length, looks, "nothing is left to look at");
});

test("a search near its cost limit looks at as many of the best deal's photos as it can pay for", async () => {
    const first: ListingReview = { ...checked(), photos: [...checked().photos, ...[3, 4, 5, 6].map(index => ({ index, url: `close-${index}.jpg` }))], reviewedPhotoCount: 6, strongGrade: true, strongGradePhotos: [2, 1] };
    const run = async (affordable: number) => {
        const sent: number[] = [];
        const result = await createStrongGrader({ marks: async () => ({ number: "58/102", hp: null }), read: async () => ({ criteria: criteria(), review: first }), save: async (_id, _criteria, value) => value,
            images: (async (urls: string[]) => urls.map(url => ({ url, dataUrl: url }))) as never,
            grade: (async (images: string[]) => {
                sent.push(images.length);
                if (images.length > affordable) throw new SearchCostLimitError();
                return { status: "graded", card: { name: "Pikachu", number: "58/102", set: null }, assessment: reading("damaged", 3) };
            }) as never }, true)(searchId, first.listingId, signal);
        return { sent, photos: result?.strongGradePhotos };
    };
    assert.deepEqual(await run(6), { sent: [2, 6], photos: [2, 1, 3, 4, 5, 6] });
    assert.deepEqual(await run(4), { sent: [2, 6, 4], photos: [2, 1, 3, 4] });
    assert.deepEqual(await run(3), { sent: [2, 6, 4, 3], photos: [2, 1, 3] });
    assert.deepEqual(await run(2), { sent: [2, 6, 4, 3], photos: [2, 1] }, "the grade it had stands");
});
