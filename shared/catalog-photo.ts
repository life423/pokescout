import type { CatalogChoice } from "./search-plan.ts";

const setKey = (value: string) => value.normalize("NFKD").toLowerCase()
    .replace(/\b(?:1st|first)\s+edition\b|\bshadowless\b|\bunlimited\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();

/** WOTC-era English sets printed in more than one edition (Base Set also Shadowless). */
export const isTwoEditionSet = Object.assign((set: string) =>
    /^(?:base|base set|jungle|fossil|team rocket|gym heroes|gym challenge|neo genesis|neo discovery|neo revelation|neo destiny)$/.test(setKey(set)), { key: setKey });

/** A set printed in one edition only. A card or sale from it that names no edition is the ordinary printing.
 * Some early promos carry a 1st Edition stamp, so a promo set never counts. */
export const isOneEditionSet = (set: string) => Boolean(set.trim()) && !isTwoEditionSet(set) && !/\bpromos?\b/i.test(set);

// The stamp area and collector number were checked against the full-size scan on
// https://www.pricecharting.com/game/pokemon-fossil/lapras-10. The other catalog
// scans for Fossil 10/62 show the 1st Edition stamp, including the TCGdex image.
export const fossilLaprasUnlimitedPhoto = "https://storage.googleapis.com/images.pricecharting.com/842b6e20c60479650ecb94efcab7876f6536a1d64bbe4622bc99454c284af7b9/1600.jpg";

// Reviewed against the English Team Rocket holo 3/82 scan on PriceCharting.
export const darkBlastoiseUnlimitedPhoto = "https://storage.googleapis.com/images.pricecharting.com/orltrwvm77p5pnwm/1600.jpg";

// English 10/102, printed artwork shadow, no edition stamp.
const mewtwoUnlimitedPhoto = "https://storage.googleapis.com/images.pricecharting.com/0374cd52bb22be6591b9807241107c22c6f72b2f071869c6e6342a156be99e10/1600.jpg";
// English cards inspected one by one on Dec 23: the right card, number and finish, no edition stamp, not in a slab, and on
// Base Set the printed artwork shadow. TCGdex's own scan of each shows the 1st Edition stamp. Base Set Machamp (8) is left
// out: no scan without a stamp was found.
const inspected: { set: string; tcgdex: string; total: number; unlimited: Record<string, string> }[] = [
    { set: "base set", tcgdex: "base1", total: 102, unlimited: {
        "alakazam/1": "c377255c9193086af0d715d279d4fda50021ddd332977ac5974dd5bd004e695c",
        "blastoise/2": "fduultrrfpaofkxz",
        "chansey/3": "va2mjhk5v2rtxxe3",
        "charizard/4": "hpgpcpsd42huitud",
        "clefairy/5": "47d59467ece3bf922c56e3d649493160dd86c45252e7895a78693de79d34b72d",
        "gyarados/6": "416dd89a3567bdca9fbccd2a751c54557bd9cf2210351de3e8913949659c6be3",
        "hitmonchan/7": "e31d05739c6a5449f22f91f25332c068c07a768deac903c6df7f70988f42df7b",
        "magneton/9": "90a71879c545bc03fb68e55744b2fb845ef4af2c25360b72410d7f8a6f9c3267",
        "nidoking/11": "ub7hurj6g3mqkl5f",
        "ninetales/12": "ywmwry3xp24ylmc4",
        "poliwrath/13": "548a35b585a2a50ad54d63bc2f5af5582d72f5bb53015b910299d38c50d7f68c",
        "venusaur/15": "jw45qdlqbx652hmf",
        "zapdos/16": "c68de3d4f63adc0f7f641ea513dd197356860fc3326d955def5c17c70052bcfc",
    } },
    { set: "jungle", tcgdex: "base2", total: 64, unlimited: {
        "vaporeon/12": "p5slyvzxcyod3so7",
        "jolteon/4": "209c395137b6c909af130554d3e7c8e52b9b782d4e2ba524bef400ce24bd2006",
        "vileplume/15": "5c9a9966ff666a8ae07735fa21be08d866f5612a8da0d6fd1009ef9207e025e0",
        "victreebel/14": "86ef56e48b2eaaa36ec8d1384320cdd9df3ce3c036adcc3d29c5a13e5ffe62f3",
        "nidoqueen/7": "uafcv4d7ay5k33xo",
    } },
    { set: "fossil", tcgdex: "base3", total: 62, unlimited: {
        "raichu/14": "fb2b68ea6143fc19534d3c0f2fd0d3f1dd61c9eecb47d9315f8d851c652c51f6",
        "hitmonlee/7": "889174a4e0c9285ad99fa919e12c830fde1f74a2d3d5002589fbc9688bbba557",
        "gengar/20": "ghox3bx33xc7se3w",
        "zapdos/15": "corr7mojwzlh6gdsexnp",
        "articuno/2": "snmsijxrd25ytvhh",
        "ditto/3": "1931b5c5dd67684b244af6b97f97044629cd6df8f040d7eb4d8d3768051a2be2",
    } },
    { set: "neo destiny", tcgdex: "neo4", total: 105, unlimited: {
        "light vaporeon/52": "ab0c9531eb86cffa3686a74d9a2851831d0b2630da81871556edeb15d0b90412",
        "light jolteon/48": "lzfped3nnp6tmjpt",
    } },
    { set: "gym challenge", tcgdex: "gym2", total: 132, unlimited: {
        "lt surge's jolteon/28": "6c945933d9a80856b761d26411591bc7b18ed7f092ce6df052b44430ed156fd1",
    } },
];
type PhotoCard = { name: string; number: string; set: string };
/** Catalogs differ on punctuation ("Lt. Surge's"), so a name is compared by its letters and digits. */
const photoKey = (card: PhotoCard) => [setKey(card.set), card.name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, ""), card.number.replace(/^0+(?=\d)/, "")].join("/");
const verifiedPhotos: Record<string, { unlimited: string; first?: string }> = {
    ...Object.fromEntries(inspected.flatMap(({ set, tcgdex, total, unlimited }) => Object.entries(unlimited).map(([card, id]) => {
        const [name, number] = card.split("/") as [string, string];
        return [photoKey({ set, name, number: `${number}/${total}` }), {
            unlimited: `https://storage.googleapis.com/images.pricecharting.com/${id}/1600.jpg`, first: `https://assets.tcgdex.net/en/${tcgdex.replace(/\d+$/, "")}/${tcgdex}/${number}/high.webp` }];
    }))),
    // No stamp and a visible artwork shadow on the English 14/102 scan.
    "base set/raichu/14/102": { unlimited: "https://images.pkmnprices.com/cards/072b5132f453d89a.webp", first: "https://assets.tcgdex.net/en/base/base1/14/high.webp" },
    "base set/mewtwo/10/102": { unlimited: mewtwoUnlimitedPhoto },
    "fossil/lapras/10/62": { unlimited: fossilLaprasUnlimitedPhoto, first: "https://assets.tcgdex.net/en/base/base3/10/high.webp" },
    "team rocket/darkblastoise/3/82": { unlimited: darkBlastoiseUnlimitedPhoto, first: "https://assets.tcgdex.net/en/base/base5/3/high.webp" },
};

export const isVerifiedCatalogPhoto = (url: string) => Object.values(verifiedPhotos).some(photo => photo.unlimited === url || photo.first === url);

const EDITIONS = ["first-edition", "unlimited", "shadowless"];
export type PhotoEdition = NonNullable<CatalogChoice["imageEdition"]>;
/** The editions a set was printed in. A set printed once has only the standard printing. */
export const editionsOf = (set: string): PhotoEdition[] => !isTwoEditionSet(set) ? ["unlimited"]
    : /^base(?: set)?$/.test(setKey(set)) ? ["first-edition", "shadowless", "unlimited"] : ["first-edition", "unlimited"];
/** The edition key used by our reference library. A modern single-edition card
 * uses the standard printing; an unspecified vintage edition remains open. */
export function referenceEdition(set: string, selected?: string | null, record?: PhotoEdition): PhotoEdition | undefined {
    if (selected && EDITIONS.includes(selected)) return selected as PhotoEdition;
    if (record) return record;
    if (/\bshadowless\b/i.test(set)) return "shadowless";
    if (/\b(?:first|1st)[ -]+edition\b/i.test(set)) return "first-edition";
    if (/\bunlimited\b/i.test(set) || !isTwoEditionSet(set)) return "unlimited";
}
const verifiedFor = (card: PhotoCard) => verifiedPhotos[photoKey(card)];

/** The edition a printing is, on a set printed in more than one: a record whose set name
 * carries no edition word is the Unlimited print. Null for a set printed once. */
export const printingEdition = (set: string, edition: PhotoEdition | null | undefined): PhotoEdition | null =>
    isTwoEditionSet(set) ? edition ?? "unlimited" : null;

/** The one stock photo for an exact printing, or null when no photo is confirmed to show it.
 * Catalogs keep one photo per record, and one record can price 1st Edition, Unlimited and
 * Shadowless together, so on those sets only a reviewed scan or a photo checked to show this
 * edition qualifies. An honest blank beats the wrong edition's stamp. */
export function printingPhoto(card: PhotoCard & { image?: string | null; imageEdition?: PhotoEdition }, edition: PhotoEdition | null | undefined): string | null {
    const wanted = printingEdition(card.set, edition);
    if (!wanted) return card.image || null;
    const verified = verifiedFor(card);
    if (verified && wanted === "unlimited") return verified.unlimited;
    if (verified?.first && wanted === "first-edition") return verified.first;
    return card.image && card.imageEdition === wanted ? card.image : null;
}

export const isLibraryImage = (url?: string) => !!url && /^\/catalog\/images\/[a-f0-9]{64}\.webp$/.test(url);

/** The catalog photos worth showing, best first. For a multi-edition card and a selected
 * edition, only photos confirmed to show that edition qualify; otherwise the card tile shows. */
export function catalogPhotosForEdition(card: Pick<CatalogChoice, "name" | "number" | "edition" | "set" | "image" | "fallbackImage" | "imageEdition" | "fallbackImageEdition" | "referenceImage"> & Partial<Pick<CatalogChoice, "finishes">>, edition: string, finish?: string): string[] {
    const reference = card.referenceImage;
    const selectedFinish = finish && finish !== "any" ? finish : card.finishes?.length === 1 ? card.finishes[0] : undefined;
    const local = reference && reference.edition === referenceEdition(card.set, edition, card.edition) && reference.finish === selectedFinish &&
        isLibraryImage(reference.url) ? [reference.url] : [];
    const verified = verifiedFor(card);
    const selected = edition === "any" ? card.edition ?? "any" : edition;
    if (verified) {
        if (selected === "unlimited" || selected === "any") return [...local, verified.unlimited];
        if (selected === "first-edition" && verified.first) return [...local, verified.first];
    }
    const strict = EDITIONS.includes(selected) && isTwoEditionSet(card.set);
    return [...local, ...([[card.image, card.imageEdition], [card.fallbackImage, card.fallbackImageEdition]] as const)
        .filter(([url, shown]) => Boolean(url) && !isLibraryImage(url) && (!strict || shown === selected))
        .map(([url]) => url!)];
}
