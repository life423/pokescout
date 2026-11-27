import type { CardSearchRequest } from "../../shared/card-search.ts";
import type { SearchPlan } from "../../shared/search-plan.ts";
import { parseCardSearch, SearchInputError } from "./card-search.ts";
import { planSearch } from "./interpret.ts";
import { resolveCatalog } from "./catalog.ts";

export function createSearchPlanner({ interpret = planSearch, catalog = resolveCatalog } = {}) {
    return async (input: unknown, signal?: AbortSignal): Promise<SearchPlan> => {
        if (!input || typeof input !== "object" || Array.isArray(input)) throw new SearchInputError("Enter a card to search for.");
        const body = input as { input?: unknown; overrides?: unknown };
        if (typeof body.input !== "string" || !body.input.trim() || body.input.length > 240) throw new SearchInputError("Describe your card in 240 characters or fewer.");
        const overrides = body.overrides ?? {};
        if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) throw new SearchInputError("Check your card search options.");
        // Validate manual fields before sending anything to a paid provider.
        const allowed = ["number", "set", "finish", "condition", "grader", "grade", "edition", "minPrice", "maxPrice"] as const;
        const manual: Partial<CardSearchRequest> = {};
        for (const key of allowed) if (Object.hasOwn(overrides, key)) (manual as Record<string, unknown>)[key] = (overrides as Record<string, unknown>)[key];
        parseCardSearch({ name: "Card", ...manual });
        const parsed = await interpret(body.input.trim(), signal);
        signal?.throwIfAborted();
        const criteria = parseCardSearch({ ...parsed.criteria, year: parsed.year ?? 0, ...manual });
        const found = await catalog({ name: criteria.name, year: parsed.year ?? undefined, set: criteria.set || undefined,
            number: criteria.number || undefined, finish: criteria.finish }, { signal });
        signal?.throwIfAborted();
        const notes = [...parsed.notes];
        if (found.status === "matched" && found.candidates.length === 1) {
            const card = found.candidates[0]!;
            criteria.number ||= card.number;
            criteria.set ||= card.set;
            if (criteria.finish === "any" && card.finishes.length === 1) criteria.finish = card.finishes[0]!;
            const unresolvedYear = notes.indexOf("The release year needs a catalog match; it does not identify an edition.");
            if (unresolvedYear >= 0) notes.splice(unresolvedYear, 1);
            notes.push("Set and card number checked against the TCGdex catalog.");
        } else if (found.status === "ambiguous") notes.push("More than one card fits. Choose the printing you meant below.");
        else if (found.status === "not-found") notes.push("The catalog could not confirm this card. Check the details before searching.");
        else if (found.status === "unavailable") notes.push("The card catalog is temporarily unavailable. No set or card number was added.");
        if (found.truncated) notes.push("Only a sample of catalog matches is shown. Add a set or card number to narrow it down.");
        if (/^base set$/i.test(criteria.set) && criteria.edition === "any") notes.push("Base Set has different editions. Choose Unlimited, Shadowless or 1st Edition to compare the same printing; Any edition browses them together.");
        return { input: parsed.input, criteria, year: parsed.year, source: parsed.source, requiresReview: parsed.source === "ai" || found.status !== "skipped",
            catalogStatus: found.status, choices: found.candidates, notes };
    };
}
export const prepareCardSearch = createSearchPlanner();
