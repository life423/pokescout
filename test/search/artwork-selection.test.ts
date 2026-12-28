import assert from "node:assert/strict";
import test from "node:test";
import type { CatalogChoice, SearchPlan } from "../../shared/search-plan.ts";
import { afterArtworkFilterEdit, artworkConflict, artworkKey, fitsArtworkFilters, intentForPlan,
    planForPick, reviewOnRetry, selectionForPlan } from "../../client/src/components/find/artwork-selection.ts";

const card: CatalogChoice = { catalogId: "ordinary", name: "Umbreon VMAX", set: "Evolving Skies",
    number: "215/203", year: 2021, finishes: ["holo"], sourceUrl: "https://example.invalid" };
const fields = { set: card.set, number: card.number, finish: "holo", edition: "any" } as const;
const plan: SearchPlan = { input: "Umbreon VMAX (Alternate Art Secret)", criteria: { name: card.name, ...fields },
    source: "ai", year: null, requiresReview: true, requiresArtworkConfirmation: true,
    catalogStatus: "matched", choices: [card], notes: [] };

test("a sole ordinary result cannot turn into an artwork pick by display, remembered ID or resubmission", () => {
    for (const initial of [null, card.catalogId]) {
        let id = initial;
        for (let attempt = 0; attempt < 3; attempt++) {
            const result = selectionForPlan(plan, fields, id, null, true);
            id = result.card?.catalogId ?? null;
            assert.deepEqual(result, { card: undefined, keptPick: false });
        }
    }
});

test("replaying interpreted defaults cannot erase an unresolved conflict", () => {
    const resolved: SearchPlan = { ...plan, input: card.name, requiresReview: false };
    delete resolved.requiresArtworkConfirmation;
    const pending = reviewOnRetry(plan, plan.input, resolved);
    assert.equal(pending.input, plan.input);
    assert.equal(pending.requiresReview, true);
    assert.equal(pending.requiresArtworkConfirmation, true);
    assert.equal(selectionForPlan(pending, fields, card.catalogId, null, true).keptPick, false);
    assert.equal(reviewOnRetry(plan, plan.input, { ...resolved, choices: [] }).requiresReview, true);
    assert.equal(reviewOnRetry(plan, card.name, resolved), resolved);
    assert.equal(reviewOnRetry(null, plan.input, resolved), resolved);
    assert.equal(selectionForPlan(pending, fields, card.catalogId, artworkKey(plan, card, fields), false).keptPick, true);
});

test("a deliberate picker choice survives an unchanged retry only for the same request and printing", () => {
    const key = artworkKey(plan, card, fields);
    const select = (request: SearchPlan, values: Record<keyof typeof fields, string> = fields) =>
        selectionForPlan(request, values, card.catalogId, key, false);
    assert.deepEqual(select(plan), { card, keptPick: true });
    for (const change of [{ input: "Umbreon VMAX (Secret Shining)" }, { year: 2020 },
        { criteria: { ...plan.criteria, name: "Umbreon V" } }, { choices: [] },
        ...[{ number: "215/230" }, { name: "Umbreon V" }, { catalogId: "different" }, { set: "Other" },
            { year: 2020 }, { finishes: ["holo" as const, "reverse-holo" as const] }].map(change => ({ choices: [{ ...card, ...change }] }))]) {
        assert.deepEqual(select({ ...plan, ...change }), { card: undefined, keptPick: false });
    }
    for (const change of [{ number: "215" }, { set: "Other" }, { finish: "any" }, { edition: "first-edition" }])
        assert.equal(select(plan, { ...fields, ...change }).card, undefined);
    assert.equal(selectionForPlan(plan, fields, null, key, true).keptPick, false);
});

test("a deliberate selection followed by a compatible finish survives a normalized retry", () => {
    const choice: CatalogChoice = { ...card, name: card.name + " (Full Art)", finishes: ["holo", "reverse-holo"] };
    const pending = { ...plan, artworkInput: plan.input, input: card.name, choices: [choice] };
    const before = { ...fields, finish: "any" };
    const picked = artworkKey(pending, choice, before);
    const selected = planForPick(pending, { ...pending.criteria, name: choice.name, finish: "any" }, true);
    assert.deepEqual(intentForPlan(selected, choice.name), { input: plan.input, name: choice.name });
    assert.equal(afterArtworkFilterEdit(selected, choice, before, fields, null), null);
    const confirmed = afterArtworkFilterEdit(selected, choice, before, fields, picked);
    assert.ok(confirmed);
    const finished = planForPick(selected, { ...selected.criteria, finish: "holo" }, false);
    const response = { ...pending, requiresReview: false };
    delete response.requiresArtworkConfirmation;
    const retry = reviewOnRetry(finished, plan.input, response);
    assert.equal(retry.requiresArtworkConfirmation, true);
    assert.deepEqual(selectionForPlan(retry, fields, choice.catalogId, confirmed, false), { card: choice, keptPick: true });
    const changed = { ...fields, finish: "reverse-holo" };
    const refreshed = afterArtworkFilterEdit(selected, choice, fields, changed, confirmed);
    assert.equal(selectionForPlan(retry, changed, choice.catalogId, refreshed, true).keptPick, true);
    assert.equal(selectionForPlan(retry, fields, choice.catalogId, refreshed, true).keptPick, false);
    assert.equal(afterArtworkFilterEdit(selected, choice, fields, { ...fields, finish: "non-holo" }, confirmed), null);
    assert.equal(afterArtworkFilterEdit(selected, choice, fields, { ...fields, number: "215/230" }, confirmed), null);
    assert.equal(afterArtworkFilterEdit(selected, { ...choice, catalogId: "other" }, fields, changed, confirmed), null);
    assert.equal(afterArtworkFilterEdit({ ...selected, artworkInput: "different artwork" }, choice, fields, changed, confirmed), null);
    assert.equal(selectionForPlan({ ...retry, artworkInput: "different artwork" }, fields, choice.catalogId, confirmed, true).keptPick, false);
});

test("switching between catalog labels keeps the interpreted name and binds only the new pick", () => {
    const first = { ...card, name: card.name + " (Full Art)" };
    const second = { ...card, catalogId: "other", name: card.name + " (Secret)" };
    const request = { ...plan, choices: [first, second] };
    const selected = planForPick(request, { ...plan.criteria, name: first.name }, false);
    const prior = artworkKey(request, first, fields);
    assert.equal(afterArtworkFilterEdit(selected, second, fields, fields, prior), null);
    const deliberate = artworkKey(selected, second, fields);
    const switched = planForPick(selected, { ...plan.criteria, name: second.name }, false);
    const retry = reviewOnRetry(switched, plan.input, request);
    assert.equal(selectionForPlan(retry, fields, second.catalogId, prior, false).keptPick, false);
    assert.equal(selectionForPlan(retry, fields, first.catalogId, deliberate, false).keptPick, false);
    assert.equal(selectionForPlan(retry, fields, second.catalogId, deliberate, false).keptPick, true);
});

test("edition changes require a compatible choice and a prior confirmation", () => {
    const choice: CatalogChoice = { ...card, edition: "unlimited" };
    const picked = artworkKey(plan, choice, fields);
    const edited = { ...fields, edition: "unlimited" };
    const confirmed = afterArtworkFilterEdit(plan, choice, fields, edited, picked);
    assert.ok(confirmed);
    assert.equal(afterArtworkFilterEdit(plan, choice, edited, { ...fields, edition: "first-edition" }, confirmed), null);
    assert.equal(afterArtworkFilterEdit(plan, choice, fields, edited, null), null);
});

test("an unlabeled edition cannot transfer an artwork pick to a newly specified edition", () => {
    const unlabeled: CatalogChoice = { ...card, imageEdition: "first-edition" };
    const request = { ...plan, choices: [unlabeled] };
    const first = { ...fields, edition: "first-edition" };
    for (const before of [fields, { ...fields, edition: "unlimited" }]) {
        const picked = artworkKey(request, unlabeled, before);
        const invalidated = afterArtworkFilterEdit(request, unlabeled, before, first, picked);
        assert.equal(invalidated, null);
        for (const id of [unlabeled.catalogId, null]) {
            assert.deepEqual(selectionForPlan(request, first, id, invalidated, true), { card: undefined, keptPick: false });
        }
    }
    // The user can still deliberately pick it again. The catalog photo proves no listing edition.
    assert.equal(artworkConflict(unlabeled, first), null);
    const fresh = artworkKey(request, unlabeled, first);
    assert.equal(selectionForPlan(request, first, unlabeled.catalogId, fresh, false).keptPick, true);
    assert.equal(afterArtworkFilterEdit(request, unlabeled, first, first, fresh), fresh);
    assert.equal(afterArtworkFilterEdit(request, unlabeled, first, fields, fresh), artworkKey(request, unlabeled, fields));
});

test("both pickers have a reason for each ineligible artwork alternative", () => {
    assert.equal(artworkConflict(card, fields), null);
    assert.equal(artworkConflict(card, { ...fields, finish: "reverse-holo" }), "Different finish");
    assert.equal(artworkConflict({ ...card, finishes: [] }, fields), "Finish unconfirmed");
    assert.equal(artworkConflict({ ...card, edition: "unlimited" }, { ...fields, edition: "first-edition" }), "Different edition");
    assert.equal(artworkConflict({ ...card, number: "" }, fields), "Missing set or card number");
});

test("incompatible or incomplete artwork choices cannot start a search", () => {
    assert.equal(fitsArtworkFilters(card, { ...fields, finish: "reverse-holo" }), false);
    assert.equal(fitsArtworkFilters({ ...card, edition: "unlimited" }, { ...fields, edition: "first-edition" }), false);
    assert.equal(fitsArtworkFilters({ ...card, number: "" }, fields), false);
    assert.equal(fitsArtworkFilters({ ...card, set: "" }, fields), false);
});

test("ordinary and scan-resolved single matches retain display and existing retry rules", () => {
    const ordinary = { ...plan, input: card.name, requiresReview: false };
    delete ordinary.requiresArtworkConfirmation;
    assert.deepEqual(intentForPlan(ordinary), { input: card.name, name: card.name });
    assert.deepEqual(selectionForPlan(ordinary, fields, null, null, false), { card, keptPick: false });
    assert.deepEqual(selectionForPlan(ordinary, fields, card.catalogId, null, false), { card, keptPick: true });
    const choices = [card, { ...card, catalogId: "second" }];
    assert.equal(selectionForPlan({ ...ordinary, choices }, fields, "second", null, false).card, choices[1]);
    assert.equal(selectionForPlan({ ...ordinary, choices }, { ...fields, finish: "reverse-holo" }, "second", null, true).card, undefined);
});
