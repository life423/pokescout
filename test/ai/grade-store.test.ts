import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";

// The grade store gets its own private data folder; never the app's data or ledger.
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "pokescout-grade-store-"));
process.env.POKEMON_FLIPPER_STORAGE = "file";
process.env.POKEMON_FLIPPER_DATA_DIR = temporary;
process.env.OPENAI_TEXT_MODEL = "gpt-6-luna";
delete process.env.OPENAI_API_KEY;
const { createGradeStore, gradeAnswers, gradeRequestFor, rubricFor } = await import("../../server/ai/grade-store.ts");
const { GRADE_RUBRICS } = await import("../../server/ai/grade-rubrics.ts");
const { publicListingAnalysisBody, runPublicListingAnalysis, setBatchCollector, reserveBatchItem, saveBatchAnswer, DeferredForBatch } = await import("../../server/ai/text.ts");
const { aiSpending } = await import("../../server/ai/spending.ts");
const { withAiUsageContext } = await import("../../server/ai/usage-context.ts");
const { FULL_ASSESSMENT_INSTRUCTIONS, RAW_TRIAGE_INSTRUCTIONS } = await import("../../server/search/listing-review.ts");
const { writeCache } = await import("../../server/lib/cache.ts");
test.after(() => {
    const target = fs.realpathSync(temporary), parent = fs.realpathSync(os.tmpdir());
    assert.ok(target.startsWith(parent + path.sep) && path.basename(target).startsWith("pokescout-grade-store-"));
    fs.rmSync(target, { recursive: true, force: true });
});

const sha = (value: string) => createHash("sha256").update(value).digest("hex");
const rubrics = { listing_full_assessment_v2: { 1: [sha("words A"), sha("words B")], 2: [sha("stricter")] } };
const request = (overrides: Record<string, unknown> = {}) => ({
    listingId: "v1|120000000009|0", stage: { analysisStage: "condition", analysisMode: "deep", schemaName: "listing_full_assessment_v2" },
    model: "gpt-6-luna", instructionsHash: sha("words A"), schemaHash: "s", textHash: "t", photoHashes: ["p1", "p2"], ...overrides,
}) as Parameters<ReturnType<typeof createGradeStore>["find"]>[0];
const store = (name: string) => createGradeStore({ directory: path.join(temporary, name), rubrics });

test("the changed listing grading rubric has its own registered version", () => {
    assert.equal(rubricFor("listing_identity_reading_v2", sha(RAW_TRIAGE_INSTRUCTIONS)), "listing_identity_reading_v2@2");
    assert.equal(rubricFor("listing_full_assessment_v2", sha(FULL_ASSESSMENT_INSTRUCTIONS)), "listing_full_assessment_v2@5");
});

test("a saved grade answers the same listing, photos, text and question", async () => {
    const grades = store("roundtrip");
    assert.equal(await grades.find(request()), null);
    const saved = await grades.save(request(), { grade: 8 }, { receipt: { tier: "priority", usage: { input_tokens: 10, output_tokens: 5 } } });
    assert.equal(saved?.rubric, "listing_full_assessment_v2@1");
    assert.deepEqual((await grades.find(request()))?.output, { grade: 8 });
    for (const changed of [{ photoHashes: ["p1", "p3"] }, { photoHashes: ["p2", "p1"] }, { textHash: "t2" }, { schemaHash: "s2" },
        { listingId: "v1|120000000010|0" }, { stage: { analysisStage: "condition", analysisMode: "verify", schemaName: "listing_full_assessment_v2" } }])
        assert.equal(await grades.find(request(changed)), null, `changed ${Object.keys(changed)[0]} must be graded again`);
});

test("reworded instructions under one rubric share grades; a new rubric grades again", async () => {
    const grades = store("rubric");
    await grades.save(request(), { grade: 7 });
    assert.deepEqual((await grades.find(request({ instructionsHash: sha("words B") })))?.output, { grade: 7 });
    assert.equal(await grades.find(request({ instructionsHash: sha("stricter") })), null);
    // Unregistered instructions match only themselves.
    assert.equal(await grades.find(request({ instructionsHash: sha("new words") })), null);
    await grades.save(request({ instructionsHash: sha("new words") }), { grade: 6 });
    assert.deepEqual((await grades.find(request({ instructionsHash: sha("new words") })))?.output, { grade: 6 });
    assert.equal(rubricFor("listing_full_assessment_v2", sha("new words"), rubrics), null);
});

test("a stronger model's grade answers a weaker model's request, never the reverse", async () => {
    const grades = store("models");
    await grades.save(request({ model: "gpt-6.1-terra" }), { grade: 9 });
    assert.deepEqual((await grades.find(request()))?.output, { grade: 9 });
    const weaker = store("models-weaker");
    await weaker.save(request(), { grade: 5 });
    assert.equal(await weaker.find(request({ model: "gpt-6.1-terra" })), null);
    assert.equal(gradeAnswers({ ...request({ model: "some-new-model" }), version: 1, id: "x", rubric: null, gradedAt: "", source: "provider", receipt: null, output: {} }, request(), rubrics), false);
});

test("the strongest, newest grade wins and repeated saves are kept once", async () => {
    let clock = Date.parse("2026-12-18T00:00:00Z");
    const grades = createGradeStore({ directory: path.join(temporary, "order"), rubrics, now: () => new Date(clock += 1000) });
    await grades.save(request(), { grade: 6 });
    await grades.save(request(), { grade: 6 });
    await grades.save(request(), { grade: 7 });
    assert.equal((await grades.list(request().listingId)).length, 2);
    assert.deepEqual((await grades.find(request()))?.output, { grade: 7 });
    await grades.save(request({ model: "gpt-6.1-terra" }), { grade: 9 });
    assert.deepEqual((await grades.find(request()))?.output, { grade: 9 });
    assert.equal(await grades.save(request(), null), null, "an unusable answer is not a grade");
});

test("concurrent saves for one listing keep every grade", async () => {
    const grades = store("concurrent");
    await Promise.all(Array.from({ length: 8 }, (_, index) => grades.save(request({ photoHashes: [`p${index}`] }), { grade: index })));
    assert.equal((await grades.list(request().listingId)).length, 8);
});

test("a corrupt grade document stops instead of buying a replacement", async () => {
    const directory = path.join(temporary, "corrupt");
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(path.join(directory, "120000000009.json"), "{not json");
    await assert.rejects(createGradeStore({ directory, rubrics }).find(request()), { code: "STORAGE_UNAVAILABLE" });
});

test("the grade request is read from the public analysis body and photo bytes", () => {
    const image = `data:image/jpeg;base64,${Buffer.from([255, 216, 255, 1]).toString("base64")}`;
    const body = publicListingAnalysisBody({ prompt: JSON.stringify({ listingId: "v1|120000000009|0", sourceFingerprint: "a".repeat(64), listingTitle: "Mewtwo", itemSpecifics: {},
        sellerCondition: "", conditionNotes: [], photoOrder: [1], analysisStage: "identity", analysisMode: "initial" }),
        images: [image], instructions: "fixture", schemaName: "listing_identity_reading_v2", schema: { type: "object" } }, false);
    const grade = gradeRequestFor(body, [image]);
    assert.equal(grade.listingId, "v1|120000000009|0");
    assert.deepEqual(grade.stage, { analysisStage: "identity", analysisMode: "initial", schemaName: "listing_identity_reading_v2" });
    assert.deepEqual(grade.photoHashes, [createHash("sha256").update(Buffer.from([255, 216, 255, 1])).digest("hex")]);
    assert.equal(grade.instructionsHash, sha("fixture"));
});

test("raw identity and grading use standard processing with identical photo evidence and reuse", async t => {
    const oldTier = process.env.POKESCOUT_AI_TIER;
    process.env.POKESCOUT_AI_TIER = "fast";
    process.env.OPENAI_API_KEY = "offline-fixture";
    t.after(() => {
        delete process.env.OPENAI_API_KEY;
        if (oldTier === undefined) delete process.env.POKESCOUT_AI_TIER;
        else process.env.POKESCOUT_AI_TIER = oldTier;
    });
    const held: unknown[] = [], sent: any[] = [];
    t.mock.method(aiSpending, "reserve", async body => { held.push(body); return {} as any; });
    t.mock.method(aiSpending, "settle", async () => {});
    t.mock.method(globalThis, "fetch", async (url, options) => {
        if (String(url).endsWith("/input_tokens")) return Response.json({ object: "response.input_tokens", input_tokens: 2000 });
        const body = JSON.parse(options.body);
        assert.deepEqual(body, held[sent.length]);
        sent.push(body);
        return Response.json({ status: "completed", service_tier: body.service_tier,
            output: [{ type: "message", content: [{ type: "output_text", text: '{"ok":true}' }] }] });
    });
    const photos = ["data:image/jpeg;base64,/9j/AA==", "data:image/jpeg;base64,/9j/AQ=="];
    for (const condition of [false, true]) {
        const images = condition ? photos : photos.slice(0, 1);
        const request = { images, instructions: condition ? FULL_ASSESSMENT_INSTRUCTIONS : "read identity",
            prompt: JSON.stringify({ listingId: "v1|120000000999|0", sourceFingerprint: "b".repeat(64), listingTitle: "Test fixture",
                sellerCondition: "", itemSpecifics: {}, conditionNotes: [], photoOrder: images.map((_, i) => i + 1),
                analysisStage: condition ? "condition" : "identity", analysisMode: condition ? "deep" : "initial",
                ...(condition && { identityEvidence: { name: null, number: null, set: null, release: null, edition: null } }) }),
            schemaName: condition ? "listing_full_assessment_v2" : "listing_identity_reading_v2", schema: { type: "object" } };
        const run = () => withAiUsageContext({ rawSearch: true }, () => runPublicListingAnalysis(request));
        await run();
        assert.equal(sent.at(-1).service_tier, "default");
        assert.equal(sent.at(-1).model, "gpt-6-luna");
        assert.deepEqual(sent.at(-1).input.at(-1).content.slice(1), images.map(image_url => ({ type: "input_image", image_url, detail: "high" })));
        if (condition) assert.equal(sent.at(-1).reasoning.effort, "low");
        await run();
    }
    assert.equal(sent.length, 2);
    assert.equal(held.length, 2);
});

test("every grading schema in use has a registered rubric", () => {
    for (const schema of ["listing_identity_reading_v2", "listing_full_assessment_v2", "listing_slab_label_v3"]) {
        const versions = GRADE_RUBRICS[schema];
        assert.ok(versions && Object.values(versions).some(hashes => hashes.length), `${schema} needs a rubric`);
        for (const hashes of Object.values(versions)) for (const hash of hashes) assert.match(hash, /^[a-f0-9]{64}$/);
    }
});

test("listing analysis reuses a grade made under reworded instructions with no provider call", async t => {
    t.mock.method(globalThis, "fetch", () => assert.fail("a stored grade must stay offline"));
    const image = `data:image/jpeg;base64,${Buffer.from([255, 216, 255, 2]).toString("base64")}`;
    const analysis = (instructions: string) => ({ prompt: JSON.stringify({ listingId: "v1|120000000011|0", sourceFingerprint: "a".repeat(64), listingTitle: "Mewtwo 10/102",
        itemSpecifics: {}, sellerCondition: "", conditionNotes: [], photoOrder: [1], analysisStage: "identity", analysisMode: "initial" }),
        images: [image], instructions, schemaName: "listing_identity_reading_v2", schema: { type: "object" } });
    // An answer saved before the grade store existed is served and copied into the store.
    const first = analysis("identity words, first draft");
    const hash = sha(JSON.stringify(publicListingAnalysisBody(first, false)));
    await writeCache(`public-listing-analysis:v1:${hash}`, { version: 1, output: { reading: "Mewtwo" } });
    assert.deepEqual(await runPublicListingAnalysis(first), { reading: "Mewtwo" });
    // Without a rubric entry the reworded prompt would need a new paid answer (no key here, so it fails).
    await assert.rejects(runPublicListingAnalysis(analysis("identity words, reworded")), /OpenAI is not configured/);
    // Registered as the same rubric, it is answered from the store.
    const registered = GRADE_RUBRICS.listing_identity_reading_v2["1"];
    registered.push(sha("identity words, first draft"), sha("identity words, reworded"));
    try { assert.deepEqual(await runPublicListingAnalysis(analysis("identity words, reworded")), { reading: "Mewtwo" }); }
    finally { registered.splice(-2, 2); }
    // POKESCOUT_AI_FRESH asks again instead of reusing anything.
    process.env.POKESCOUT_AI_FRESH = "1";
    try { await assert.rejects(runPublicListingAnalysis(first), /OpenAI is not configured/); }
    finally { delete process.env.POKESCOUT_AI_FRESH; }
});

test("overnight pre-grading queues an unanswered check, and its batch answer serves the live search", async t => {
    t.mock.method(globalThis, "fetch", () => assert.fail("a queued check is never sent live"));
    const settled: unknown[] = [];
    t.mock.method(aiSpending, "settle", async (_reservation: unknown, result: unknown) => { settled.push(result); });
    const image = `data:image/jpeg;base64,${Buffer.from([255, 216, 255, 3]).toString("base64")}`;
    const request = { prompt: JSON.stringify({ listingId: "v1|120000000012|0", sourceFingerprint: "b".repeat(64), listingTitle: "Mewtwo 10/102",
        itemSpecifics: {}, sellerCondition: "", conditionNotes: [], photoOrder: [1], analysisStage: "identity", analysisMode: "initial" }),
        images: [image], instructions: "identity words for the batch", schemaName: "listing_identity_reading_v2", schema: { type: "object" } };
    const queued: any[] = [];
    setBatchCollector(item => queued.push(item));
    try { await withAiUsageContext({ searchId: "test-search" }, () => assert.rejects(runPublicListingAnalysis(request), DeferredForBatch)); }
    finally { setBatchCollector(null); }
    assert.equal(queued.length, 1);
    assert.equal(queued[0].step, "Confirm listing identity");
    const usage = { input_tokens: 1000, output_tokens: 100 };
    const reserve = t.mock.method(aiSpending, "reserve", async (_body, context, stage) => {
        assert.equal(context.searchId, "test-search");
        assert.equal(context.rawSearch, true);
        assert.equal(stage, "review");
        return { searchId: context.searchId, attemptId: "batch", model: "gpt-6-luna" };
    });
    const held = await reserveBatchItem(queued[0], 1200);
    assert.equal(reserve.mock.callCount(), 1, "paid work is reserved before submission");
    assert.equal(await saveBatchAnswer(held, { status: "completed", usage,
        output: [{ type: "message", content: [{ type: "output_text", text: '{"reading":"Mewtwo"}' }] }] }), true);
    assert.equal(reserve.mock.callCount(), 1, "batch collection must not reserve again");
    assert.deepEqual(settled, [{ status: "completed", usage, service_tier: "batch",
        output: [{ type: "message", content: [{ type: "output_text", text: '{"reading":"Mewtwo"}' }] }] }], "booked at the batch price");
    assert.deepEqual(await runPublicListingAnalysis(request), { reading: "Mewtwo" }, "the live search reuses the batch answer offline");
});
