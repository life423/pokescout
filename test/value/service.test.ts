import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { finishesOf, printingFrom, valueCard } from "../../server/value/service.ts";
import { parseTarget } from "../../server/value/routes.ts";
import { parseTitleVerdicts, titleCheckRequest } from "../../server/value/title-check.ts";

const fixture = (name: string) => JSON.parse(fs.readFileSync(new URL(`../fixtures/value/${name}`, import.meta.url), "utf8"));

test("the printing comes from the catalog's own variant label", () => {
    const detail = fixture("charizard-base-detail.json");
    assert.deepEqual(finishesOf(detail), ["holo"]);
    const printing = printingFrom(detail, "holo");
    assert.equal(printing.number, "4/102");
    assert.equal(printing.variant, "Holofoil");
    assert.equal(printing.edition, null);
    assert.throws(() => printingFrom(detail, "reverse-holo"), /no prices in this finish/);
});

test("a card value from recorded responses, with title verdicts applied", async () => {
    const pages: Record<string, unknown> = { "/cards/12927?currency=usd": fixture("charizard-base-detail.json") };
    const psa = fixture("charizard-base-psa8.json");
    const get = async (path: string) => pages[path] ?? (path.includes("/listings/ebay?") ? { ...psa, pagination: { has_more: false } } : null);
    let asked = 0;
    const value = await valueCard({ catalogId: "pkmnprices-12927", target: { kind: "graded", grader: "PSA", grade: "8", qualifier: null }, today: "2026-12-18" }, undefined, {
        get, titles: async sales => {
            asked = sales.length;
            const lonely = sales.find(sale => /New Cert/.test(sale.title))!;
            return { verdicts: new Map([[lonely.id, { keep: false, reason: "Title doesn't fit this card", condition: null }]]), complete: true };
        } });
    assert.equal(value.printing.finish, "holo");
    assert.ok(asked > 0 && asked < 20);
    assert.equal(value.sales.find(sale => /New Cert/.test(sale.title))!.reason, "ai-title");
    assert.equal(value.estimate.method, "ebay");
    assert.ok(value.estimate.price! > 1000);
    assert.equal(value.tcgplayer.length, 5);
    assert.deepEqual(value.notes, []);
});

test("title verdicts: a drop needs a reason, and conditions are checked", () => {
    const request = titleCheckRequest(["a", "b"], printingFrom(fixture("charizard-base-detail.json"), "holo"), { kind: "raw", condition: "NM" });
    assert.match(request.instructions, /Charizard 4\/102, Base Set, Holofoil, English/);
    assert.deepEqual(JSON.parse(request.prompt), { titles: [{ index: 0, title: "a" }, { index: 1, title: "b" }] });
    const parsed = parseTitleVerdicts({ verdicts: [{ index: 0, keep: false, reason: "lot", condition: null }, { index: 1, keep: true, reason: null, condition: "XX" }, { index: 9, keep: false }] }, 2);
    assert.deepEqual(parsed, [{ keep: false, reason: "Title describes more than one card", condition: null }, { keep: true, reason: null, condition: null }]);
});

test("targets: conditions, graders, half grades and qualifier tiers", () => {
    assert.deepEqual(parseTarget({ kind: "raw", condition: "LP" }), { kind: "raw", condition: "LP" });
    assert.equal(parseTarget({ kind: "raw", condition: "EX" }), null);
    assert.deepEqual(parseTarget({ kind: "graded", grader: "CGC", grade: 9.5 }), { kind: "graded", grader: "CGC", grade: "9.5", qualifier: null });
    assert.deepEqual(parseTarget({ kind: "graded", grader: "CGC", grade: "10", qualifier: "Pristine" }), { kind: "graded", grader: "CGC", grade: "10", qualifier: "Pristine" });
    assert.equal(parseTarget({ kind: "graded", grader: "PSA", grade: "10", qualifier: "Pristine" }), null);
    assert.equal(parseTarget({ kind: "graded", grader: "PSA", grade: "11" }), null);
});
