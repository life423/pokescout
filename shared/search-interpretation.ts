import type { CardSearchRequest } from "./card-search.ts";

export interface SearchInterpretation {
    input: string;
    criteria: CardSearchRequest;
    year: number | null;
    source: "local" | "ai";
    ambiguous: ("set" | "number" | "edition" | "finish")[];
    notes: string[];
}
