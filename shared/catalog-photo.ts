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

// Reviewed against the English Team Rocket holo 3/82 scan on PriceCharting.
export const darkBlastoiseUnlimitedPhoto = "https://storage.googleapis.com/images.pricecharting.com/orltrwvm77p5pnwm/1600.jpg";

// English 10/102, printed artwork shadow, no edition stamp.
const mewtwoUnlimitedPhoto = "https://storage.googleapis.com/images.pricecharting.com/0374cd52bb22be6591b9807241107c22c6f72b2f071869c6e6342a156be99e10/1600.jpg";
const verifiedPhotos: Record<string, { unlimited: string; first?: string }> = {
    "base set/mewtwo/10/102": { unlimited: mewtwoUnlimitedPhoto },
    "fossil/lapras/10/62": { unlimited: fossilLaprasUnlimitedPhoto, first: "https://assets.tcgdex.net/en/base/base3/10/high.webp" },
    "team rocket/dark blastoise/3/82": { unlimited: darkBlastoiseUnlimitedPhoto, first: "https://assets.tcgdex.net/en/base/base5/3/high.webp" },
};

export const isVerifiedCatalogPhoto = (url: string) => Object.values(verifiedPhotos).some(photo => photo.unlimited === url || photo.first === url);

const EDITIONS = ["first-edition", "unlimited", "shadowless"];

/** The catalog photos worth showing, best first. For a multi-edition card and a selected
 * edition, only photos confirmed to show that edition qualify; otherwise the card tile shows. */
export function catalogPhotosForEdition(card: Pick<CatalogChoice, "name" | "number" | "edition" | "set" | "image" | "fallbackImage" | "imageEdition" | "fallbackImageEdition">, edition: string): string[] {
    const number = card.number.replace(/^0+(?=\d)/, "");
    const verified = verifiedPhotos[[setKey(card.set), card.name.trim().toLowerCase(), number].join("/")];
    const selected = edition === "any" ? card.edition ?? "any" : edition;
    if (verified) {
        if (selected === "unlimited" || selected === "any") return [verified.unlimited];
        if (selected === "first-edition" && verified.first) return [verified.first];
    }
    const strict = EDITIONS.includes(edition) && isTwoEditionSet(card.set);
    return ([[card.image, card.imageEdition], [card.fallbackImage, card.fallbackImageEdition]] as const)
        .filter(([url, shown]) => Boolean(url) && (!strict || shown === edition))
        .map(([url]) => url!);
}

/** True when a shown catalog photo is confirmed to be the selected edition (or any edition is fine). */
export const catalogPhotoConfirmed = (card: Pick<CatalogChoice, "set">, edition: string) =>
    !EDITIONS.includes(edition) || isTwoEditionSet(card.set);
