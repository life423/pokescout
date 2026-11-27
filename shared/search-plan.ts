import type { CardSearchRequest } from "./card-search.ts";

export interface CatalogChoice {
    catalogId: string;
    name: string;
    number: string;
    set: string;
    year: number;
    finishes: Array<"holo" | "reverse-holo" | "non-holo">;
    sourceUrl: string;
}

export interface SearchPlan {
    input: string;
    criteria: CardSearchRequest;
    year: number | null;
    source: "local" | "ai";
    requiresReview: boolean;
    catalogStatus: "skipped" | "matched" | "ambiguous" | "not-found" | "unavailable";
    choices: CatalogChoice[];
    notes: string[];
}
