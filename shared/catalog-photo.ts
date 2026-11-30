import type { CatalogChoice } from "./search-plan.ts";

type Stamp = NonNullable<CatalogChoice["imageStamp"]>;
/** The catalog photos worth showing for the selected edition, best first. */
export function catalogPhotosForEdition(card: Pick<CatalogChoice, "image" | "fallbackImage" | "imageStamp" | "fallbackImageStamp">, edition: string): string[] {
    const wanted: Stamp | null = edition === "first-edition" ? "first-edition" : edition === "unlimited" || edition === "shadowless" ? "none" : null;
    return [[card.image, card.imageStamp], [card.fallbackImage, card.fallbackImageStamp]]
        .filter((entry): entry is [string, Stamp | undefined] => Boolean(entry[0]) && (!wanted || !entry[1] || entry[1] === wanted))
        .map(([url]) => url);
}
