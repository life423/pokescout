import type { CatalogChoice, SearchPlan } from "../../../../shared/search-plan.ts";

type Printing = { set: string; number: string; finish: string; edition: string };

export function intentForPlan(plan: SearchPlan, name = plan.criteria.name) {
    return { input: plan.artworkInput ?? plan.input, name };
}

// The first interpretation can replace a conflicting default in the form.
// Replaying those new defaults is not a decision about the original conflict.
export function reviewOnRetry(previous: SearchPlan | null, input: string, prepared: SearchPlan): SearchPlan {
    if (!previous?.requiresArtworkConfirmation || intentForPlan(previous).input !== input ||
        prepared.requiresArtworkConfirmation) return prepared;
    return { ...prepared, input, requiresReview: true, requiresArtworkConfirmation: true };
}

export function artworkConflict(card: CatalogChoice, fields: Printing) {
    if (!card.set || !card.number) return "Missing set or card number";
    if (fields.edition !== "any" && card.edition && card.edition !== fields.edition) return "Different edition";
    if (fields.finish !== "any" && !card.finishes.some(finish => finish === fields.finish))
        return card.finishes.length ? "Different finish" : "Finish unconfirmed";
    return null;
}

export function fitsArtworkFilters(card: CatalogChoice, fields: Printing) {
    return !artworkConflict(card, fields);
}

// The form uses a catalog label after a pick. Preserve the interpreted name
// across finish changes and switches between alternatives until the next retry.
export type PickerPlan = SearchPlan & { interpretedName?: string };

export function planForPick(plan: PickerPlan, criteria: SearchPlan["criteria"], needsFinish: boolean): PickerPlan {
    return { ...plan, criteria, requiresReview: needsFinish,
        ...(plan.requiresArtworkConfirmation && { interpretedName: plan.interpretedName ?? plan.criteria.name }) };
}

export function artworkKey(plan: PickerPlan, card: CatalogChoice, fields: Printing) {
    return JSON.stringify([intentForPlan(plan).input, plan.interpretedName ?? plan.criteria.name, plan.year, fields.set, fields.number,
        fields.finish, fields.edition, card.catalogId, card.name, card.set, card.number, card.year,
        card.edition, [...card.finishes].sort(), card.exclusiveFinish]);
}

export function afterArtworkFilterEdit(plan: PickerPlan, card: CatalogChoice, before: Printing,
    next: Printing, confirmed: string | null): string | null {
    // An unlabeled card can be picked again, but cannot confirm a new edition.
    if (before.edition !== next.edition && next.edition !== "any" && card.edition !== next.edition) return null;
    if (!confirmed || !plan.requiresArtworkConfirmation || !fitsArtworkFilters(card, next) ||
        before.set !== next.set || before.number !== next.number ||
        confirmed !== artworkKey(plan, card, before)) return null;
    return artworkKey(plan, card, next);
}

export function selectionForPlan(plan: SearchPlan, fields: Printing, selectedId: string | null,
    confirmation: string | null, manualFinish: boolean) {
    const finishChosen = fields.finish !== "any" || manualFinish;
    if (plan.requiresArtworkConfirmation) {
        const card = plan.choices.find(choice => choice.catalogId === selectedId &&
            fitsArtworkFilters(choice, fields) && confirmation === artworkKey(plan, choice, fields));
        return { card, keptPick: !!card && finishChosen };
    }
    // Ordinary searches can display a sole result automatically.
    const card = plan.choices.length === 1 ? plan.choices[0]
        : plan.choices.find(choice => choice.catalogId === selectedId &&
            (fields.edition === "any" || !choice.edition || choice.edition === fields.edition) &&
            (fields.finish === "any" || !choice.finishes.length || choice.finishes.some(finish => finish === fields.finish)));
    return { card, keptPick: !!card && card.catalogId === selectedId && finishChosen };
}
