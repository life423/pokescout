import assert from "node:assert/strict";
import test from "node:test";
import { createSearchInterpreter, validateInterpretation, SearchInterpretationError } from "../../server/search/interpret.ts";
import { getAiUsageContext, withAiUsageContext, getAiDispatchSignal, withAiDispatchSignal, withAcceptedAiResponse } from "../../server/ai/usage-context.ts";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createAiSpendingGuard, estimateRequestUsd, reserveRawRequestUsd, reportedUsd, SearchCostLimitError } from "../../server/ai/spending.ts";

const reading = (changes: Record<string, unknown> = {}) => ({ name: "Charizard", set: null, number: null, year: null,
    finish: null, edition: null, grader: null, grade: null, condition: null, unsupported: [], ...changes });

test("explicit photo condition filters stay distinct from slab grades and each other", () => {
    for (const [words, condition] of [["mint", "mint"], ["near mint", "near-mint"],
        ["mint or near mint", "mint-or-near-mint"], ["exclude damaged", "exclude-damaged"],
        ["moderately played", "moderately-played"], ["MP", "moderately-played"],
        ["heavily played", "heavily-played"], ["highly played", "heavily-played"], ["HP", "heavily-played"],
        ["damaged", "damaged"], ["DMG", "damaged"]]) {
        assert.equal(validateInterpretation(reading({ condition }), "Charizard " + words).criteria.condition, condition);
    }
    assert.throws(() => validateInterpretation(reading({ condition: "mint" }), "Charizard near mint"), /condition/);
    assert.equal(validateInterpretation(reading(), "Charizard 120 HP").criteria.condition, undefined);
    assert.equal(validateInterpretation(reading({ number: "4/102", condition: "heavily-played" }), "Charizard 4/102 HP").criteria.condition, "heavily-played");
    assert.throws(() => validateInterpretation(reading({ condition: "damaged" }), "Charizard no damaged"), /condition/);
});

test("replay English Ampharos with any edition from the live PSA 7 search", () => {
    const input = "English Ampharos Neo Genesis 1/111 holo PSA 7 any edition";
    const saved = reading({ name: "Ampharos", set: "Neo Genesis", number: "1/111", finish: "holo",
        grader: "PSA", grade: "7", unsupported: ["English", "any edition"] });
    assert.deepEqual(validateInterpretation(saved, input).criteria, {
        name: "Ampharos", set: "Neo Genesis", number: "1/111", finish: "holo", grader: "PSA", grade: "7", edition: "any",
    });
    assert.throws(() => validateInterpretation({ ...saved, unsupported: [...saved.unsupported, "signed"] }, input + " signed"),
        /supports one English card/);
});

test("single-token printed names always use AI interpretation", async () => {
    for (const input of ["charizard", "Ampharos", "Ho-Oh", "Farfetch'd"]) {
        let calls = 0;
        const plan = createSearchInterpreter({ interpret: async text => {
            calls++; assert.equal(text, input); return reading({ name: input });
        } });
        const result = await plan(input);
        assert.equal(calls, 1); assert.equal(result.source, "ai");
        assert.equal(result.criteria.name, input);
        assert.equal(result.year, null);
        assert.deepEqual(result.ambiguous, ["set", "number", "edition", "finish"]);
    }
});
test("compound printed names retain their complete form through interpretation", async () => {
    for (const input of ["Charizard ex", "Dark Charizard", "Blaine's Charizard", "Mr. Mime", "Shining Magikarp", "Alolan Vulpix"]) {
        let calls = 0;
        const plan = createSearchInterpreter({ interpret: async text => {
            calls++; assert.equal(text, input); return reading({ name: input });
        } });
        const result = await plan(input);
        assert.equal(calls, 1); assert.equal(result.source, "ai");
        assert.equal(result.criteria.name, input); assert.equal(result.criteria.set, undefined);
    }
});
test("Ampharos Aquapolis uses interpretation to separate the card from its set", async () => {
    let calls = 0;
    const plan = createSearchInterpreter({ interpret: async text => {
        calls++; assert.equal(text, "ampharos aquapolis");
        return reading({ name: "Ampharos", set: "Aquapolis" });
    } });
    const result = await plan("ampharos aquapolis");
    assert.equal(calls, 1); assert.equal(result.source, "ai");
    assert.deepEqual(result.criteria, { name: "Ampharos", set: "Aquapolis" });
    assert.equal(result.year, null);
    assert.throws(() => validateInterpretation(reading({ name: "Blastoise", set: "Base Set", number: "2/102" }), "ampharos aquapolis"),
        /did not preserve your card request/);
});
test("1999 Charizard holo is interpreted without invented set, number or edition", async () => {
    let calls = 0;
    const plan = createSearchInterpreter({ interpret: async text => { calls++; assert.equal(text, "1999 Charizard holo"); return reading({ year: 1999, finish: "holo" }); } });
    const result = await plan("1999 Charizard holo");
    assert.equal(calls, 1);
    assert.deepEqual(result.criteria, { name: "Charizard", finish: "holo" });
    assert.equal(result.year, 1999);
    assert.deepEqual(result.ambiguous, ["set", "number", "edition"]);
});
test("explicit set, number, finish and printing survive natural wording", () => {
    const result = validateInterpretation(reading({ set: "Base Set", number: "4/102", finish: "holo", edition: "first-edition" }),
        "Find me the best Charizard Base Set 4/102 first edition holo");
    assert.deepEqual(result.criteria, { name: "Charizard", set: "Base Set", number: "4/102", finish: "holo", edition: "first-edition" });
    assert.deepEqual(result.ambiguous, []);
});
test("missing identity is never invented from model memory", () => {
    for (const change of [{ set: "Base Set" }, { number: "4/102" }, { edition: "unlimited" }]) {
        assert.throws(() => validateInterpretation(reading({ year: 1999, finish: "holo", ...change }), "1999 Charizard holo"), SearchInterpretationError);
    }
});
test("omitted explicit fields, changed grades and stripped printed forms are rejected", () => {
    assert.throws(() => validateInterpretation(reading({ finish: "holo" }), "1999 Charizard holo"));
    assert.throws(() => validateInterpretation(reading(), "Charizard #4/102"));
    assert.throws(() => validateInterpretation(reading({ grader: "PSA", grade: "10" }), "Charizard PSA 9"));
    assert.throws(() => validateInterpretation(reading({ finish: "holo" }), "Dark Charizard holo"));
    assert.throws(() => validateInterpretation(reading({ finish: "holo" }), "Blaine's Charizard holo"));
    assert.throws(() => validateInterpretation(reading({ finish: "holo" }), "Charizard ex holo"));
    assert.throws(() => validateInterpretation(reading({ name: "Magikarp" }), "shining magikarp"), /omitted part/);
    assert.throws(() => validateInterpretation(reading({ name: "Vulpix" }), "Alolan Vulpix"), /omitted part/);
    assert.throws(() => validateInterpretation(reading({ name: "Garchomp" }), "Garchomp LV.X"), /omitted part/);
});
test("negation of wear and stamps leaves an explicit finish intact", () => {
    for (const [phrase,finish] of [["no creases holo","holo"],["no stamp holo","holo"],
        ["without whitening reverse holo","reverse-holo"],["no scratches or bends non-holo","non-holo"]] as const) {
        const text = "Charizard " + phrase;
        assert.equal(validateInterpretation(reading({finish}),text).criteria.finish,finish);
        for (const other of ["holo","reverse-holo","non-holo",null]) if (other !== finish)
            assert.throws(()=>validateInterpretation(reading({finish:other}),text),SearchInterpretationError);
    }
    for (const text of ["not the shiny reverse holo", "no stamp, not reverse holo", "without reverse holo",
        "no creases and not holo", "no holo or non-holo"]) {
        assert.throws(()=>validateInterpretation(reading({ finish:"holo" }),"Charizard "+text),SearchInterpretationError);
    }
});

test("a damage exclusion alone or at the end of a wear list never requests a damaged card", () => {
    for (const [phrase, finish] of [["not damaged", null], ["no creases or damaged", null],
        ["not DMG holo", "holo"], ["excluding damaged reverse holo", "reverse-holo"],
        ["no creases or damaged holo", "holo"],
        ["without bends and DMG reverse holo", "reverse-holo"], ["no scratches or damaged", null],
        ["no scratches and no damaged", null]] as const) {
        const text = "Charizard " + phrase;
        for (const condition of ["damaged", null] as const)
            assert.throws(() => validateInterpretation(reading({ finish, condition }), text), SearchInterpretationError);
        assert.equal(validateInterpretation(reading({ finish, condition: "exclude-damaged" }), text).criteria.condition, "exclude-damaged");
    }
    assert.equal(validateInterpretation(reading({ finish: "holo", condition: "damaged" }),
        "Charizard damaged holo").criteria.condition, "damaged");
});

test("Crystal Guardians keeps the requested holo and rejects the explicitly excluded reverse", async () => {
    const input = "Charizard 4/100 EX Crystal Guardians, holo, not reverse holo";
    const exact = { name: "Charizard", set: "EX Crystal Guardians", number: "4/100", finish: "holo" };
    let calls = 0;
    const interpret = createSearchInterpreter({ interpret: async () => { calls++; return reading(exact); } });
    assert.deepEqual((await interpret(input)).criteria, exact);
    assert.equal(calls, 1);
    for (const finish of ["reverse-holo", "non-holo", null])
        assert.throws(() => validateInterpretation(reading({ ...exact, finish }), input), /finish/);
    for (const change of [{ number: "4/102" }, { set: "EX Dragon" }, { edition: "first-edition" },
        { condition: "mint" }, { grader: "PSA", grade: "9" }])
        assert.throws(() => validateInterpretation(reading({ ...exact, ...change }), input), SearchInterpretationError);
});

test("ruling out a flaw or a lot keeps the finish named after it", () => {
    for (const flaw of ["no dents", "no major creases", "no surface scratches", "no creases or dents", "no edge wear", "no damage",
        "without print lines", "no writing", "no proxies", "no lots"])
        for (const finish of ["holo", "reverse-holo"])
            assert.equal(validateInterpretation(reading({ finish }), `Charizard ${flaw} ${finish.replace("-", " ")}`).criteria.finish, finish, flaw);
    for (const text of ["no dents or reverse holo", "not a reverse holo"])
        assert.throws(() => validateInterpretation(reading({ finish: "reverse-holo" }), "Charizard " + text), /finish/, text);
});

test("negated finishes do not choose another printing or weaken contradictory requests", () => {
    for (const phrase of ["Holo (Reverse)", "Holo (Rev)", "Holo [Rev.]", "Holo - Reverse",
        "Reverse - Holo", "Rev. - Holo", "Reverse  Holo", "ReverseHolo", "Rev. – Holo", "Reverse\tHolo"]) {
        assert.equal(validateInterpretation(reading({ finish: "reverse-holo" }), "Charizard " + phrase).criteria.finish, "reverse-holo", phrase);
        assert.throws(() => validateInterpretation(reading({ finish: "holo" }), "Charizard " + phrase), /finish/, phrase);
        assert.equal(validateInterpretation(reading({ finish: "holo" }), "Charizard holo, not " + phrase).criteria.finish, "holo", phrase);
    }
    assert.equal(validateInterpretation(reading({ finish: "holo", condition: "exclude-damaged" }),
        "Charizard no damaged holo").criteria.finish, "holo");
    for (const [text, finish] of [
        ["holo, not reverse", "holo"], ["not reverse holo, regular holo", "holo"],
        ["holographic — no reverse-holo", "holo"], ["non-holo, not reverse holo", "non-holo"],
        ["reverse holo, not regular holo", "reverse-holo"], ["rev. holo, not non-holo", "reverse-holo"],
        ["non holo, not holo", "non-holo"], ["holo, not a reverse holo", "holo"],
    ]) assert.equal(validateInterpretation(reading({ finish }), "Charizard " + text).criteria.finish, finish, text);
    for (const text of ["not reverse holo", "no holo", "holo or reverse holo", "holo, not holo", "non-holo and holo",
        "no reverse holo or non-holo", "without regular holo / reverse holo", "not the shiny reverse holo"])
        for (const finish of [null, "holo", "reverse-holo", "non-holo"])
            assert.throws(() => validateInterpretation(reading({ finish }), "Charizard " + text), /finish/, text);
});

test("grade, condition and reverse finish are distinct explicit constraints", () => {
    const result = validateInterpretation(reading({ finish: "reverse-holo", grader: "CGC", grade: "9.5" }), "Find Charizard reverse holo CGC 9.5");
    assert.equal(result.criteria.grader, "CGC");
    assert.equal(result.criteria.grade, "9.5");
    assert.equal(result.criteria.finish, "reverse-holo");
    assert.equal(validateInterpretation(reading({ condition: "near-mint", grader: "raw" }), "Charizard raw NM").criteria.condition, "near-mint");
});
test("unsupported language does not silently become an English query", () => {
    assert.throws(() => validateInterpretation(reading({ unsupported: ["Japanese"] }), "Japanese Charizard"));
    assert.throws(() => validateInterpretation(reading(), "Japanese Charizard"));
    assert.throws(() => validateInterpretation(reading({ grader: "PSA", grade: "9" }), "Japanese Charizard PSA 9"));
    assert.throws(() => validateInterpretation(reading({ grader: "PSA", grade: "9" }), "Charizard PSA 9 or TAG"));
    assert.throws(() => validateInterpretation(reading({ grader: "CGC", grade: "9" }), "Charizard CGC 9 or SGC"));
});
test("explicit price limits cannot be silently omitted, while best-deal wording remains supported", () => {
    for (const input of ["Charizard under $50", "Charizard under 50", "Charizard 50 dollars"])
        assert.throws(() => validateInterpretation(reading(), input), /Price limits/);
    assert.equal(validateInterpretation(reading(), "Find the best deal on Charizard").criteria.name, "Charizard");
});

test("typed budgets direct users to price controls before any AI request", async () => {
    let calls = 0;
    const plan = createSearchInterpreter({ interpret: async () => { calls++; return reading(); } });
    for (const input of ["Mewtwo under $40", "Mewtwo between 20 and 40", "Mewtwo at least 15 dollars"])
        await assert.rejects(plan(input), /Minimum and Maximum price fields/);
    assert.equal(calls, 0);
});
test("AI unavailability never silently skips interpretation and aborted inputs do no work", async () => {
    const plan = createSearchInterpreter({ interpret: async () => { throw new Error("provider details"); } });
    for (const input of ["charizard", "Ampharos", "1999 Charizard holo"])
        await assert.rejects(plan(input), error => error instanceof SearchInterpretationError && error.status === 503 && !error.message.includes("provider details"));
    const controller = new AbortController(); controller.abort();
    await assert.rejects(plan("charizard", controller.signal), { name: "AbortError" });
    await assert.rejects(plan(""), SearchInterpretationError);
    await assert.rejects(plan("x".repeat(301)), SearchInterpretationError);
});
test("interpretation inherits original search attribution", async () => {
    const id = "a23e726a-0323-442a-bd36-e57d5bed6015";
    const plan = createSearchInterpreter({ interpret: async () => { assert.equal(getAiUsageContext().searchId, id); return reading({ year: 1999 }); } });
    await withAiUsageContext({ searchId: id }, () => plan("1999 Charizard"));
});
test("accepted response accounting survives browser cancellation without enabling another dispatch", async () => {
    const controller = new AbortController();
    const searchId = "a23e726a-0323-442a-bd36-e57d5bed6015";
    await withAiUsageContext({ searchId }, () => withAiDispatchSignal(controller.signal, async () => {
        controller.abort();
        let settled = false;
        await withAcceptedAiResponse(async () => {
            await Promise.resolve();
            // SQL spending mutations check this context when acquiring their lock.
            getAiDispatchSignal()?.throwIfAborted();
            assert.equal(getAiDispatchSignal(), undefined);
            assert.equal(getAiUsageContext().searchId, searchId);
            settled = true;
        });
        assert.equal(settled, true);
        assert.equal(getAiDispatchSignal(), controller.signal);
        assert.throws(() => getAiDispatchSignal()?.throwIfAborted(), { name: "AbortError" });
    }));
});

test("one spending guard: pause, per-search cap, cautious estimate, then the reported cost", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "spending-guard-"));
    try {
        const guard = createAiSpendingGuard({ directory });
        const searchId = "aa415852-6ef5-4a28-b191-e390f363547e";
        const body = { model: "gpt-5.4-mini", service_tier: "default", max_output_tokens: 900, input: "Charizard" };
        await assert.rejects(guard.reserve(body, { searchId }), { code: "AI_PAUSED" }, "no control file means paused");
        await guard.configure({ paused: false, perSearchCapUsd: 0.01 });
        const estimate = estimateRequestUsd(body);
        assert.ok(estimate > 0.004 && estimate < 0.01, "output tokens dominate a short request");
        const reservation = await guard.reserve(body, { searchId });
        assert.equal((await guard.summary(searchId)).heldUsd, estimate);
        await guard.settle(reservation, { usage: { input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 0 } } });
        const after = await createAiSpendingGuard({ directory }).summary(searchId);
        assert.equal(after.heldUsd, 0); assert.equal(after.settledUsd, 0.000165); assert.equal(after.unsettledAttempts, 0);
        await assert.rejects(guard.reserve({ ...body, max_output_tokens: 10000 }, { searchId }), { code: "AI_BUDGET" });
        await guard.configure({ paused: true, perSearchCapUsd: null, pauseReason: "Paused by me" });
        await assert.rejects(guard.reserve(body, { searchId }), /Paused by me/);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test("search stages reserve room for ranking and share concurrent holds across restarts", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "search-cost-"));
    try {
        const guard = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await guard.configure({ paused: false, perSearchCapUsd: null });
        const search = { searchId: "2279715a-0714-413d-b4f5-04cbd8775d59" };
        const plan = search;
        const body = (output: number) => ({ model: "gpt-6-luna", max_output_tokens: output });
        await guard.reserve(body(16000), plan, "prepare");
        await assert.rejects(guard.reserve(body(5000), plan, "prepare"), SearchCostLimitError);
        const attempts = await Promise.allSettled(Array.from({ length: 4 }, () => guard.reserve(body(100000), search, "review")));
        assert.equal(attempts.filter(r => r.status === "fulfilled").length, 3);
        const reopened = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await assert.rejects(reopened.reserve(body(100000), search, "review"), SearchCostLimitError);
        await reopened.reserve(body(100000), search, "verify");
        await assert.rejects(reopened.reserve(body(50000), search, "verify"), SearchCostLimitError);
        await reopened.reserve(body(60000), search, "compare");
        for (const stage of ["compare", "chat", "verify", "review"] as const)
            await assert.rejects(reopened.reserve(body(30000), search, stage), SearchCostLimitError);
        assert.ok((await reopened.summary()).committedUsd <= 0.25);
        assert.equal((await reopened.summary(search.searchId)).attempts, 6);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test("POKESCOUT_AI_LIMITS=off lifts stage ceilings and the per-search cap but keeps the daily budget", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "search-cost-"));
    const saved = { limits: process.env.POKESCOUT_AI_LIMITS, daily: process.env.POKESCOUT_DAILY_AI_USD };
    process.env.POKESCOUT_AI_LIMITS = "off"; process.env.POKESCOUT_DAILY_AI_USD = "1";
    try {
        const guard = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await guard.configure({ paused: false, perSearchCapUsd: 0.05 });
        const search = { searchId: "8f0e6a8e-3d8a-4b4e-9a7e-0c1d2e3f4a5b" };
        const body = (output: number) => ({ model: "gpt-6-luna", max_output_tokens: output });
        for (let i = 0; i < 3; i++) await guard.reserve(body(500000), search, "review");
        assert.ok((await guard.summary(search.searchId)).heldUsd > 0.25);
        await assert.rejects(guard.reserve(body(2000000), search, "review"), /daily AI budget/);
    } finally {
        for (const [key, value] of [["POKESCOUT_AI_LIMITS", saved.limits], ["POKESCOUT_DAILY_AI_USD", saved.daily]] as const)
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test("a configured cap can tighten the hard ungraded search budget", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "search-cost-"));
    try {
        const guard = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await guard.configure({ paused: false, perSearchCapUsd: 0.12 });
        const raw = { searchId: "5d9e2c41-0f3b-4a7e-8c6d-2b1a0e9f8d7c", rawSearch: true };
        const body = (output: number) => ({ model: "gpt-6-luna", service_tier: "default", max_output_tokens: output });
        for (let i = 0; i < 3; i++) await guard.reserve(body(68_000), raw, "review");
        assert.ok((await guard.summary(raw.searchId)).committedUsd > 0.10);
        await assert.rejects(guard.reserve(body(68_000), raw, "review"), /spending cap/);
        await assert.rejects(guard.reserve(body(600000), { searchId: "6e0f3d52-1a4c-4b8f-9d7e-3c2b1f0a9e8d" }, "review"), SearchCostLimitError);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test("[critical:openai] the raw 25 cent cap survives restart and applies even with administrator-style limit exemptions", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "raw-cost-"));
    const previous = { limits: process.env.POKESCOUT_AI_LIMITS, daily: process.env.POKESCOUT_DAILY_AI_USD, tier: process.env.POKESCOUT_AI_TIER };
    process.env.POKESCOUT_AI_LIMITS = "off"; process.env.POKESCOUT_DAILY_AI_USD = "100"; process.env.POKESCOUT_AI_TIER = "fast";
    try {
        const guard = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await guard.configure({ paused: false, perSearchCapUsd: null });
        const searchId = "a1e2c341-0f3b-4a7e-8c6d-2b1a0e9f8d7c";
        const raw = { searchId, rawSearch: true }, body = (output: number) => ({ model: "gpt-6-luna", max_output_tokens: output });
        await guard.reserve(body(80_000), raw, "review");
        await guard.reserve(body(80_000), raw, "review");
        await assert.rejects(guard.reserve(body(80_000), raw, "review"), SearchCostLimitError, "leave room to finish the comparison");
        const reopened = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await reopened.reserve(body(55_000), { searchId }, "compare");
        await assert.rejects(reopened.reserve(body(45_000), { searchId }, "chat"), SearchCostLimitError, "later work cannot bypass the persisted raw cap");
        assert.ok((await reopened.summary(searchId)).committedUsd <= 0.25);
        await reopened.configure({ paused: false, perSearchCapUsd: 0.10 });
        await assert.rejects(reopened.reserve(body(120_000), { searchId: "c1e2c341-0f3b-4a7e-8c6d-2b1a0e9f8d7c", rawSearch: true }, "review"), /spending cap/, "a lower configured cap still applies");
    } finally {
        for (const [key, value] of [["POKESCOUT_AI_LIMITS", previous.limits], ["POKESCOUT_DAILY_AI_USD", previous.daily], ["POKESCOUT_AI_TIER", previous.tier]] as const)
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test("invalid raw spending evidence fails closed instead of bypassing the cap", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "raw-cost-invalid-"));
    try {
        const guard = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await guard.configure({ paused: false, perSearchCapUsd: null });
        const searchId = "b1e2c341-0f3b-4a7e-8c6d-2b1a0e9f8d7c", file = path.join(directory, "ai-spending-v2.json");
        const corrupt = JSON.stringify({ version: 2, searches: { [searchId]: { spentUsd: "unknown", heldUsd: 0, attempts: 0, open: {} } } });
        await fs.writeFile(file, corrupt);
        await assert.rejects(guard.reserve({ model: "gpt-6-luna", max_output_tokens: 1000 }, { searchId, rawSearch: true }, "review"), { code: "AI_ACCOUNTING" });
        assert.equal(await fs.readFile(file, "utf8"), corrupt);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test("concurrent raw requests share one review budget across guard instances", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "raw-cost-concurrent-"));
    const previous = { limits: process.env.POKESCOUT_AI_LIMITS, daily: process.env.POKESCOUT_DAILY_AI_USD, tier: process.env.POKESCOUT_AI_TIER };
    process.env.POKESCOUT_AI_LIMITS = "off"; process.env.POKESCOUT_DAILY_AI_USD = "100"; process.env.POKESCOUT_AI_TIER = "fast";
    try {
        const a = createAiSpendingGuard({ directory, holdWaitMs: 0 }), b = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await a.configure({ paused: false, perSearchCapUsd: null });
        const context = { searchId: "d1e2c341-0f3b-4a7e-8c6d-2b1a0e9f8d7c", rawSearch: true };
        const results = await Promise.allSettled(Array.from({ length: 8 }, (_, index) => (index % 2 ? a : b).reserve(
            { model: "gpt-6-luna", max_output_tokens: 80_000 }, context, "review")));
        assert.equal(results.filter(result => result.status === "fulfilled").length, 2);
        assert.ok(results.filter(result => result.status === "rejected").every(result => result.reason instanceof SearchCostLimitError));
        assert.ok((await a.summary(context.searchId)).committedUsd <= 0.20);
    } finally {
        for (const [key, value] of [["POKESCOUT_AI_LIMITS", previous.limits], ["POKESCOUT_DAILY_AI_USD", previous.daily], ["POKESCOUT_AI_TIER", previous.tier]] as const)
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test("raw image workers reserve the full documented context bound before dispatch", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "raw-image-bound-"));
    const previous = { limits: process.env.POKESCOUT_AI_LIMITS, daily: process.env.POKESCOUT_DAILY_AI_USD, tier: process.env.POKESCOUT_AI_TIER };
    process.env.POKESCOUT_AI_LIMITS = "off"; process.env.POKESCOUT_DAILY_AI_USD = "100"; process.env.POKESCOUT_AI_TIER = "fast";
    try {
        const a = createAiSpendingGuard({ directory, holdWaitMs: 0 }), b = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await a.configure({ paused: false, perSearchCapUsd: null });
        const context = { searchId: "d1e2c341-0f3b-4a7e-8c6d-2b1a0e9f8d7d", rawSearch: true };
        const body = { model: "gpt-6-luna", service_tier: "priority", max_output_tokens: 9000,
            input: [{ type: "input_image", image_url: "data:image/jpeg;base64,AA==", detail: "high" }] };
        const results = await Promise.allSettled(Array.from({ length: 8 }, (_, index) => (index % 2 ? a : b).reserve(body, context, "review")));
        const accepted = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
        assert.equal(accepted.length, 0, "an uncounted image could exceed the entire allowance");
        assert.ok(results.filter(result => result.status === "rejected").every(result => result.reason instanceof SearchCostLimitError));
        assert.equal((await a.summary(context.searchId)).capUsd, 0.25);
        assert.equal((await a.summary(context.searchId)).committedUsd, 0);
        await assert.rejects(a.reserve(body, context, "review"), SearchCostLimitError);
        const comparison = await a.reserve({ model: "gpt-6-luna", max_output_tokens: 900 }, context, "compare");
        assert.ok(comparison, "the final comparison can still use its reserved budget");
    } finally {
        for (const [key, value] of [["POKESCOUT_AI_LIMITS", previous.limits], ["POKESCOUT_DAILY_AI_USD", previous.daily], ["POKESCOUT_AI_TIER", previous.tier]] as const)
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test("raw reservations retain their hold if the receipt omits its billing tier", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "raw-unknown-tier-"));
    try {
        const guard = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await guard.configure({ paused: false, perSearchCapUsd: null });
        const context = { searchId: "d1e2c341-0f3b-4a7e-8c6d-2b1a0e9f8d7e", rawSearch: true };
        const reservation = await guard.reserve({ model: "gpt-6-luna", max_output_tokens: 9000,
            input: [{ type: "input_image", image_url: "data:image/jpeg;base64,AA==" }] }, context, "review", undefined, 1000);
        const held = (await guard.summary(context.searchId)).heldUsd;
        await guard.settle(reservation, { usage: { input_tokens: 1, output_tokens: 1 } });
        assert.equal((await guard.summary(context.searchId)).settledUsd, held);
        assert.equal(reportedUsd("gpt-6.1-terra", { service_tier: "priority", usage: { input_tokens: 300_000, output_tokens: 1000 } }), 1.215);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test("a request that fits once other holds settle waits for them instead of ending the search", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "search-cost-"));
    try {
        const guard = createAiSpendingGuard({ directory, holdWaitMs: 5000 });
        await guard.configure({ paused: false, perSearchCapUsd: null });
        const search = { searchId: "8c1f1d2e-7a55-4c3b-9d0e-1f2a3b4c5d6e" };
        const body = (output: number) => ({ model: "gpt-6-luna", max_output_tokens: output });
        const first = await guard.reserve(body(300000), search, "review");
        const waiting = guard.reserve(body(100000), search, "review");
        await new Promise(resolve => setTimeout(resolve, 300));
        await guard.settle(first, { usage: { input_tokens: 1000, output_tokens: 1000 }, service_tier: "flex" });
        await waiting;
        await assert.rejects(guard.reserve(body(400000), search, "review"), SearchCostLimitError, "spending alone above the ceiling never waits");
        const stopped = new AbortController();
        const blocked = guard.reserve(body(360000), search, "review", stopped.signal);
        stopped.abort();
        await assert.rejects(blocked);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test("raw image workers wait for their own in-flight daily reservations to settle", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "raw-daily-holds-"));
    const previous = { daily: process.env.POKESCOUT_DAILY_AI_USD, tier: process.env.POKESCOUT_AI_TIER };
    process.env.POKESCOUT_DAILY_AI_USD = "0.018";
    process.env.POKESCOUT_AI_TIER = "fast";
    try {
        const guard = createAiSpendingGuard({ directory, holdWaitMs: 5000 });
        await guard.configure({ paused: false, perSearchCapUsd: null });
        const context = { searchId: "6b1f1d2e-7a55-4c3b-9d0e-1f2a3b4c5d6e", rawSearch: true };
        const body = { model: "gpt-6-luna", max_output_tokens: 9000,
            input: [{ type: "input_image", image_url: "data:image/jpeg;base64,AA==" }] };
        const first = await guard.reserve(body, context, "review", undefined, 1000);
        const second = guard.reserve(body, context, "review", undefined, 1000);
        await new Promise(resolve => setTimeout(resolve, 300));
        await guard.settle(first, { service_tier: "priority", usage: { input_tokens: 1000, output_tokens: 1000,
            input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } } });
        const held = await second;
        assert.ok(held);
        assert.ok((await guard.sharedDailyBudget()).committedUsd <= 0.018);
        assert.ok((await guard.summary(context.searchId)).committedUsd <= 0.25);
    } finally {
        for (const [key, value] of [["POKESCOUT_DAILY_AI_USD", previous.daily], ["POKESCOUT_AI_TIER", previous.tier]] as const)
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test("concurrent counted image requests cannot reserve or settle beyond the raw cap", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "raw-counted-cap-"));
    const previous = { daily: process.env.POKESCOUT_DAILY_AI_USD, tier: process.env.POKESCOUT_AI_TIER };
    process.env.POKESCOUT_DAILY_AI_USD = "100"; process.env.POKESCOUT_AI_TIER = "fast";
    try {
        const guard = createAiSpendingGuard({ directory, holdWaitMs: 0 });
        await guard.configure({ paused: false, perSearchCapUsd: null });
        const context = { searchId: "7b1f1d2e-7a55-4c3b-9d0e-1f2a3b4c5d6e", rawSearch: true };
        const body = { model: "gpt-6-luna", service_tier: "default", max_output_tokens: 9000,
            input: [{ type: "input_image", image_url: "data:image/jpeg;base64,AA==" }] };
        const results = await Promise.allSettled(Array.from({ length: 500 }, () => guard.reserve(body, context, "review", undefined, 5000)));
        const accepted = results.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
        assert.equal(accepted.length, Math.floor(0.20 / reserveRawRequestUsd(body, 5000, "standard")), "standard raw reviews must not reserve Fast prices");
        assert.ok(results.some(result => result.status === "rejected"), "the review budget still stops excess work");
        assert.ok((await guard.summary(context.searchId)).committedUsd <= 0.20);
        await Promise.all(accepted.map(item => guard.settle(item, { service_tier: "default", usage: {
            input_tokens: 9096, output_tokens: 9000, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 9096,
                cache_write_tokens_details: { ttl_30m_tokens: 0, ttl_12h_tokens: 9096 } } } })));
        assert.ok((await guard.summary(context.searchId)).settledUsd <= 0.25);
    } finally {
        for (const [key, value] of [["POKESCOUT_DAILY_AI_USD", previous.daily], ["POKESCOUT_AI_TIER", previous.tier]] as const)
            if (value === undefined) delete process.env[key]; else process.env[key] = value;
        await fs.rm(directory, { recursive: true, force: true });
    }
});

test("Luna preflight and settlement include long-context rates and actual Flex tier", () => {
    const usage = { input_tokens: 300000, output_tokens: 2000, input_tokens_details: { cached_tokens: 10000, cache_write_tokens: 20000 } };
    assert.equal(reportedUsd("gpt-6-luna", { usage, service_tier: "flex" }), 0.03035);
    assert.ok(estimateRequestUsd({ model: "gpt-6-luna", max_output_tokens: 2000, input: "x".repeat(300000) }) > 0.076);
});

test("photos raise the estimate, incomplete receipts keep it, and an unknown model is refused", () => {
    const image = { model: "gpt-5.4-mini", max_output_tokens: 100, input: [{ role: "user", content: [{ type: "input_image", image_url: "data:image/jpeg;base64,AAAA" }] }] };
    assert.ok(estimateRequestUsd(image) > estimateRequestUsd({ ...image, input: "x" }) + 0.002);
    assert.equal(reportedUsd("gpt-5.4-mini", { usage: { input_tokens: 10 } }), null);
    assert.throws(() => estimateRequestUsd({ model: "unknown-model", max_output_tokens: 10 }), { code: "AI_INPUT_PREFLIGHT" });
});

test("a grade never supplies a missing collector number", () => {
    const psa = reading({ grader: "PSA", grade: "8.5" });
    assert.equal(validateInterpretation(psa, "Charizard PSA grade 8.5").criteria.grade, "8.5");
    assert.throws(() => validateInterpretation({ ...psa, number: "8" }, "Charizard PSA 8.5"), /collector number/);
    assert.equal(validateInterpretation({ ...psa, number: "4/102" }, "Charizard 4/102 PSA 8.5").criteria.number, "4/102");
});
