import type { CardSearchRequest } from "./card-search.ts";

export interface CatalogChoice {
    catalogId: string;
    name: string;
    number: string;
    set: string;
    /** A missing release year stays unknown rather than copying the search text. */
    year: number | null;
    finishes: Array<"holo" | "reverse-holo" | "non-holo">;
    /** Explicit catalog printing label; absent means the catalog does not establish it. */
    edition?: "unlimited" | "first-edition" | "shadowless";
    /** Catalog reference artwork, not a photo or condition assessment of an offer. */
    image?: string;
    /** A second catalog's artwork for the same card, shown if the first fails to load. */
    fallbackImage?: string;
    /** Which edition each catalog photo shows, for cards printed in both 1st Edition and Unlimited. */
    imageStamp?: "first-edition" | "none";
    fallbackImageStamp?: "first-edition" | "none";
    provider?: "PKMNPrices" | "TCGdex";
    /** Additional catalog evidence used to resolve a missing year or finish. */
    metadataSourceUrl?: string;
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
