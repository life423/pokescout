import type { CatalogChoice } from "./search-plan.ts";

const setKey = (value: string) => value.normalize("NFKD").toLowerCase()
    .replace(/\b(?:1st|first)\s+edition\b|\bshadowless\b|\bunlimited\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();

/** WOTC-era English sets printed in more than one edition (Base Set also Shadowless). */
export const isTwoEditionSet = Object.assign((set: string) =>
    /^(?:base|base set|jungle|fossil|team rocket|gym heroes|gym challenge|neo genesis|neo discovery|neo revelation|neo destiny)$/.test(setKey(set)), { key: setKey });

// The stamp area and collector number were checked against the full-size scan on
// https://www.pricecharting.com/game/pokemon-fossil/lapras-10. The other catalog
// scans for Fossil 10/62 show the 1st Edition stamp, including the TCGdex image.
export const fossilLaprasUnlimitedPhoto = "https://storage.googleapis.com/images.pricecharting.com/842b6e20c60479650ecb94efcab7876f6536a1d64bbe4622bc99454c284af7b9/1600.jpg";

const EDITIONS = ["first-edition", "unlimited", "shadowless"];

/** The catalog photos worth showing, best first. For a multi-edition card and a selected
 * edition, only photos confirmed to show that edition qualify; otherwise the card tile shows. */
export function catalogPhotosForEdition(card: Pick<CatalogChoice, "name" | "number" | "set" | "image" | "fallbackImage" | "imageEdition" | "fallbackImageEdition">, edition: string): string[] {
    if (setKey(card.set) === "fossil" && card.name.toLowerCase() === "lapras" && card.number === "10/62") {
        if (edition === "unlimited") return [fossilLaprasUnlimitedPhoto];
        if (edition === "first-edition") return ["https://assets.tcgdex.net/en/base/base3/10/high.webp"];
    }
    const strict = EDITIONS.includes(edition) && isTwoEditionSet(card.set);
    return ([[card.image, card.imageEdition], [card.fallbackImage, card.fallbackImageEdition]] as const)
        .filter(([url, shown]) => Boolean(url) && (!strict || shown === edition))
        .map(([url]) => url!);
}

/** True when a shown catalog photo is confirmed to be the selected edition (or any edition is fine). */
export const catalogPhotoConfirmed = (card: Pick<CatalogChoice, "set">, edition: string) =>
    !EDITIONS.includes(edition) || isTwoEditionSet(card.set);
