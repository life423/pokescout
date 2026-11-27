import assert from "node:assert/strict";
import test from "node:test";
import { createSearchInterpreter, validateInterpretation, SearchInterpretationError } from "../../server/search/interpret.ts";
import { verifiedCacheOptions } from "../../server/ai/input-preflight.ts";
import { getAiUsageContext, withAiUsageContext, getAiDispatchSignal, withAiDispatchSignal, withAcceptedAiResponse } from "../../server/ai/usage-context.ts";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createAiSpendingGuard, aiInputHash } from "../../server/ai/spending.ts";

const reading = (changes: Record<string, unknown> = {}) => ({ name: "Charizard", set: null, number: null, year: null,
    finish: null, edition: null, grader: null, grade: null, condition: null, unsupported: [], ...changes });

test("ordinary printed names bypass AI and keep forms", async () => {
    const plan = createSearchInterpreter({ interpret: async () => { throw new Error("must not call"); } });
    for (const input of ["charizard", "Charizard ex", "Dark Charizard", "Blaine's Charizard", "Mr. Mime"]) {
        const result = await plan(input);
        assert.equal(result.source, "local");
        assert.equal(result.criteria.name, input);
        assert.equal(result.year, null);
        assert.deepEqual(result.ambiguous, ["set", "number", "edition", "finish"]);
    }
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
test("safe unavailable error and abort preserve plain search fallback", async () => {
    const plan = createSearchInterpreter({ interpret: async () => { throw new Error("provider details"); } });
    await assert.rejects(plan("1999 Charizard holo"), error => error instanceof SearchInterpretationError && error.status === 503 && !error.message.includes("provider details"));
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
test("verified current model omits unsupported cache parameters while legacy validation remains", () => {
    assert.equal(verifiedCacheOptions({ model: "gpt-5.4-mini" }), true);
    assert.equal(verifiedCacheOptions({ model: "gpt-5.4-mini", prompt_cache_options: { mode: "explicit", ttl: "30m" } }), false);
    assert.equal(verifiedCacheOptions({ model: "gpt-5.6-luna", prompt_cache_options: { mode: "explicit", ttl: "30m" } }), true);
});

test("mini reservations settle current usage and preserve ledger across guard recreation", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "card-intent-budget-"));
    try {
        const options = { directory, preflight: async (body: unknown) => ({ inputHash: aiInputHash(body), inputTokens: 100 }) };
        const guard = createAiSpendingGuard(options);
        await guard.configure({ paused: false, perSearchCapUsd: 0.01 });
        const searchId = "aa415852-6ef5-4a28-b191-e390f363547e";
        const body = { model: "gpt-5.4-mini", service_tier: "default", max_output_tokens: 900, input: "Charizard" };
        const reservation = await guard.reserve(body, { searchId });
        const before = await guard.summary(searchId);
        assert.equal(before.attempts, 1);
        assert.equal(before.heldUsd, 0.004125);
        await guard.settle(reservation, { model: "gpt-5.4-mini", service_tier: "default", usage: {
            input_tokens: 100, output_tokens: 20, input_tokens_details: { cached_tokens: 0 },
        } });
        const after = await createAiSpendingGuard(options).summary(searchId);
        assert.equal(after.attempts, 1);
        assert.equal(after.unsettledAttempts, 0);
        assert.equal(after.committedUsd, 0.000165);
        assert.equal(after.capUsd, 0.01);
        await assert.rejects(guard.reserve({ ...body, max_output_tokens: 10000 }, { searchId }), { code: "AI_BUDGET" });
        assert.equal((await guard.summary(searchId)).attempts, 1);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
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

test("mini alias settles only its verified response snapshot", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "card-intent-snapshot-"));
    try {
        const guard = createAiSpendingGuard({ directory, preflight: async (body: unknown) => ({ inputHash: aiInputHash(body), inputTokens: 431 }) });
        await guard.configure({ paused: false, perSearchCapUsd: 0.01 });
        const body = { model: "gpt-5.4-mini", service_tier: "default", max_output_tokens: 900, input: "1999 Charizard holo" };
        const knownId = "e7839131-4e74-494a-8173-bfe4ac9c3bd2";
        const unknownId = "e7839131-4e74-494a-8173-bfe4ac9c3bd3";
        const receipt = { model: "gpt-5.4-mini-2026-03-17", service_tier: "default", usage: {
            input_tokens: 431, output_tokens: 55, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
        } };
        await guard.settle(await guard.reserve(body, { searchId: knownId }), receipt);
        const known = await guard.summary(knownId);
        assert.equal(known.unsettledAttempts, 0);
        assert.equal(known.committedUsd, 0.00057075);
        const reservation = await guard.reserve(body, { searchId: unknownId });
        const before = await guard.summary(unknownId);
        await guard.settle(reservation, { ...receipt, model: "gpt-5.4-mini-2026-03-18" });
        const unknown = await guard.summary(unknownId);
        assert.equal(unknown.unsettledAttempts, 1);
        assert.equal(unknown.committedUsd, before.committedUsd);
        assert.equal(unknown.heldUsd, before.heldUsd);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
});
