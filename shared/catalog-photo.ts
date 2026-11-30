import type { CatalogChoice } from "./search-plan.ts";

const setKey = (value: string) => value.normalize("NFKD").toLowerCase()
    .replace(/\b(?:1st|first)\s+edition\b|\bshadowless\b|\bunlimited\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();

/** WOTC-era English sets printed in more than one edition (Base Set also Shadowless). */
export const isTwoEditionSet = Object.assign((set: string) =>
    /^(?:base|base set|jungle|fossil|team rocket|gym heroes|gym challenge|neo genesis|neo discovery|neo revelation|neo destiny)$/.test(setKey(set)), { key: setKey });

const EDITIONS = ["first-edition", "unlimited", "shadowless"];

/** The catalog photos worth showing, best first. For a multi-edition card and a selected
 * edition, only photos confirmed to show that edition qualify; otherwise the card tile shows. */
export function catalogPhotosForEdition(card: Pick<CatalogChoice, "set" | "image" | "fallbackImage" | "imageEdition" | "fallbackImageEdition">, edition: string): string[] {
    const strict = EDITIONS.includes(edition) && isTwoEditionSet(card.set);
    return ([[card.image, card.imageEdition], [card.fallbackImage, card.fallbackImageEdition]] as const)
        .filter(([url, shown]) => Boolean(url) && (!strict || shown === edition))
        .map(([url]) => url!);
}

/** True when a shown catalog photo is confirmed to be the selected edition (or any edition is fine). */
export const catalogPhotoConfirmed = (card: Pick<CatalogChoice, "set">, edition: string) =>
    !EDITIONS.includes(edition) || isTwoEditionSet(card.set);
