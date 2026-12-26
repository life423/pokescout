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

// Scrydex keeps a scan of every Base Set card in each edition ("base1-4u" is Unlimited, "base1-4s" Shadowless). All were inspected on
// Dec 23: the right card and number, no stamp, and either the artwork shadow with "96, 98" in the copyright line (Unlimited) or
// neither with "98, 99" (Shadowless). TCGdex's own scan of all 102 shows the 1st Edition stamp. Left out: Machamp (8), whose
// "Unlimited" scan has a stamp and which has no Shadowless one, and Shadowless Pikachu (58), which comes from PriceCharting below.
const baseSet = ["alakazam|blastoise|chansey|charizard|clefairy|gyarados|hitmonchan|machamp|magneton|mewtwo|nidoking|ninetales|poliwrath|raichu|venusaur|zapdos|beedrill|dragonair",
    "dugtrio|electabuzz|electrode|pidgeotto|arcanine|charmeleon|dewgong|dratini|farfetch'd|growlithe|haunter|ivysaur|jynx|kadabra|kakuna|machoke|magikarp|magmar|nidorino",
    "poliwhirl|porygon|raticate|seel|wartortle|abra|bulbasaur|caterpie|charmander|diglett|doduo|drowzee|gastly|koffing|machop|magnemite|metapod|nidoran♂|onix|pidgey",
    "pikachu|poliwag|ponyta|rattata|sandshrew|squirtle|starmie|staryu|tangela|voltorb|vulpix|weedle|clefairy doll|computer search|devolution spray|impostor professor oak",
    "item finder|lass|pokémon breeder|pokémon trader|scoop up|super energy removal|defender|energy retrieval|full heal|maintenance|pluspower|pokémon center|pokémon flute",
    "pokédex|professor oak|revive|super potion|bill|energy removal|gust of wind|potion|switch|double colorless energy|fighting energy|fire energy|grass energy",
    "lightning energy|psychic energy|water energy"].join("|").split("|");
const baseSetScans = (mark: "u" | "s", without: number[]) => Object.fromEntries(baseSet.flatMap((name, i) => without.includes(i + 1) ? [] : [[`${name}/${i + 1}`, `base1-${i + 1}${mark}`]]));
// English cards inspected one by one on Dec 23: the right card, number and finish, no edition stamp, not in a slab, and on
// Base Set the printed artwork shadow. TCGdex's own scan of each shows the 1st Edition stamp.
const inspected: { set: string; tcgdex: string; total: number; unlimited: Record<string, string>; shadowless?: Record<string, string> }[] = [
    { set: "base set", tcgdex: "base1", total: 102, unlimited: {
        ...baseSetScans("u", [8]),
        "nidoran m/55": "base1-55u", "imposter professor oak/73": "base1-73u",
        "alakazam/1": "c377255c9193086af0d715d279d4fda50021ddd332977ac5974dd5bd004e695c",
        "blastoise/2": "fduultrrfpaofkxz",
        "chansey/3": "va2mjhk5v2rtxxe3",
        "charizard/4": "hpgpcpsd42huitud",
        "clefairy/5": "47d59467ece3bf922c56e3d649493160dd86c45252e7895a78693de79d34b72d",
        "gyarados/6": "416dd89a3567bdca9fbccd2a751c54557bd9cf2210351de3e8913949659c6be3",
        "hitmonchan/7": "e31d05739c6a5449f22f91f25332c068c07a768deac903c6df7f70988f42df7b",
        "magneton/9": "90a71879c545bc03fb68e55744b2fb845ef4af2c25360b72410d7f8a6f9c3267",
        "mewtwo/10": "0374cd52bb22be6591b9807241107c22c6f72b2f071869c6e6342a156be99e10",
        "nidoking/11": "ub7hurj6g3mqkl5f",
        "ninetales/12": "ywmwry3xp24ylmc4",
        "poliwrath/13": "548a35b585a2a50ad54d63bc2f5af5582d72f5bb53015b910299d38c50d7f68c",
        "venusaur/15": "jw45qdlqbx652hmf",
        "zapdos/16": "c68de3d4f63adc0f7f641ea513dd197356860fc3326d955def5c17c70052bcfc",
        "pikachu/58": "edi66k3j3htnzmqn",
    }, shadowless: {
        ...baseSetScans("s", [8, 58]),
        "nidoran m/55": "base1-55s", "imposter professor oak/73": "base1-73s",
        "blastoise/2": "0f6ceabe0130339374548abe87c18eb15bdb5b5b4dd3fb3fce8f3b72798ea32a",
        "charizard/4": "ym4hvnapxhl5iuny",
        "machop/52": "9c18a375ba27e94c322d5f36deea05e1cad6a8ce679776d2cc49d8d108cf5e6e",
        "pikachu/58": "0274c505e8000ad3f92669113e24b292166030512a6913df1c8a86ef3f0b7446",
        "poliwag/59": "93e552cfe5d9dc83b6d1c7000fae7e7a682968145f572b6041f538ab94952b89",
    } },
    { set: "jungle", tcgdex: "base2", total: 64, unlimited: {
        // The 1st Edition non-holo was printed with the Base Set artwork by mistake, so Unlimited is a different picture.
        "electrode/18": "6c4e42efa823d71a1f2229b4aaf6a3cf7644aa77e2dd927b2bbfff7e112193ce",
        "vaporeon/12": "p5slyvzxcyod3so7",
        "jolteon/4": "209c395137b6c909af130554d3e7c8e52b9b782d4e2ba524bef400ce24bd2006",
        "vileplume/15": "5c9a9966ff666a8ae07735fa21be08d866f5612a8da0d6fd1009ef9207e025e0",
        "victreebel/14": "86ef56e48b2eaaa36ec8d1384320cdd9df3ce3c036adcc3d29c5a13e5ffe62f3",
        "nidoqueen/7": "uafcv4d7ay5k33xo",
        "pikachu/60": "9e7a066358c2b41dd12f750dd098c42c0e077f48354cb2c38717fbd3ae3147b2",
    } },
    { set: "fossil", tcgdex: "base3", total: 62, unlimited: {
        "gengar/5": "bz35k24srfg6jbvn",
        "raichu/14": "fb2b68ea6143fc19534d3c0f2fd0d3f1dd61c9eecb47d9315f8d851c652c51f6",
        "hitmonlee/7": "889174a4e0c9285ad99fa919e12c830fde1f74a2d3d5002589fbc9688bbba557",
        "gengar/20": "ghox3bx33xc7se3w",
        "zapdos/15": "corr7mojwzlh6gdsexnp",
        "articuno/2": "snmsijxrd25ytvhh",
        "ditto/3": "1931b5c5dd67684b244af6b97f97044629cd6df8f040d7eb4d8d3768051a2be2",
        "kabutops/9": "d77df893673b9f45b3ac5122935c50e1bd5257186fc49fd205720941d518c52b",
    } },
    { set: "team rocket", tcgdex: "base5", total: 82, unlimited: {
        "dark magneton/11": "7ab32ed71a706ba89e520cc94bde87886db1c03f66462348fca29bb269ca94e9",
        "dark vileplume/13": "bae5b5e67b26a9b648368446c4d13888f21d20a6e972c29c8cdee8b3fd6b262d",
        "dark charizard/4": "3kxjx6x4lrshbmpw",
        "dark blastoise/20": "34329f8c4607d1f146425eba7a4faf2a49e7b69ec69bffeb26fdb36e54ce9a50",
    } },
    { set: "neo genesis", tcgdex: "neo1", total: 111, unlimited: {
        "pichu/12": "2591045f67bb8b7e8fba39884e1959a4b7186d8f4c208345e84827e0230d1bd1",
        "ampharos/1": "35951895ae33ce1e4db7ebdcb2a59bb7e6c5081722f1ec3596e895c8366196b1",
        "togetic/16": "875103b3424d0e45a36bfc8a8b10c51c1f43db13e0e105996e746ef070ed32dc",
    } },
    { set: "neo discovery", tcgdex: "neo2", total: 75, unlimited: {
        "houndoom/4": "ece3eda192464671ff421196bf847d71e589154826ba1c2ddbbd0ee39504cbb0",
        "scizor/10": "9ab1b92ebab19045fb024f665370c4128a34bcc3e6984b09c9d284b9474baf71",
        "tyranitar/12": "913e19ba45c624af42a2b9d5700146652211e0ab6fdc9e99f0ee0660d781524c",
        "espeon/1": "91ea19afca122150578d743d5d6c279815860b742e51d1343a2ab0aedf1f1586",
        "umbreon/13": "wqfqwqijx4z7iewd",
        "umbreon/32": "72baeee84904f7fc2e754c32ee7c64745a9f34930a328360506cdb3428b0253a",
    } },
    { set: "neo revelation", tcgdex: "neo3", total: 64, unlimited: {
        "entei/6": "45a70ac98508d902a0e70878a8487d6f83e159c9fff4e86d5f915ca1251faae6",
        "suicune/14": "6d5e9e7b7460358575be754e4d027b5666338afcd5a26045858d78d95947c8e9",
        "shining gyarados/65": "ceebe7f9eef12c8f1cad435fc4c8151625296a0cc141423b2b0efa5bf084a917",
    } },
    { set: "neo destiny", tcgdex: "neo4", total: 105, unlimited: {
        "dark espeon/4": "9ac32076cfa04bba82c63482cf899dbd5825ec7bb7cac4dfcf563b3c59ba6a29",
        "dark gengar/6": "43dc9b20d5d716e77c0ed68a9047ef71eadd22ea14c3af5a00b7cc39a43d0434",
        "light dragonite/14": "19084e9432189d50e3d2a0217222fc112a624d504758f72f8d2b99d931d127d3",
        "light vaporeon/52": "ab0c9531eb86cffa3686a74d9a2851831d0b2630da81871556edeb15d0b90412",
        "light jolteon/48": "lzfped3nnp6tmjpt",
    } },
    { set: "gym heroes", tcgdex: "gym1", total: 132, unlimited: {
        "erika's dragonair/4": "d50da43c52173c56d5b0a4c6512f982232b375f166c364a050d5aabbe77d2bbd",
        "lt surge's electabuzz/6": "64370adddd37a75f571a6c62b245521fb61d0d2ddd4c4284267a8236c3fd4e8e",
        "rocket's hitmonchan/11": "26c7ba03ca88297ccf84519688d0d9b9180a01dc2f942423feb22fdc95e45a91",
        "rocket's scyther/13": "1a89b4cf0abe9170aafa71cf0cc11297405d72182893dca5a03af0850e4b017b",
        "misty's seadra/9": "1f4d11614445ffbd5e721c69f8b103583fcf1bc9205799965bead0d0bc64c3e9",
    } },
    { set: "gym challenge", tcgdex: "gym2", total: 132, unlimited: {
        "erika's venusaur/4": "58a9ffdf1ac183a31790bddf63795b4dd7263ae30801e030cf88758d40047baf",
        "giovanni's gyarados/5": "7001fe2bb2c7b3af85355971e5b7efcda2f96d9a6e3d42a42ecccf44eee49a9b",
        "misty's gyarados/13": "67cf07f9aeaf9d972c611bde8befdb73624cdb4efef3f8d4aada2991b3d296e6",
        "rocket's mewtwo/14": "2264a746c1b060c9239fd827297fb71669c430509b90d26c1eea06f8de9b610e",
        "rocket's zapdos/15": "8db39924b80aa6ef9fdc2694424f899643e3079da5a1780f02098326034b9c8d",
        "blaine's charizard/2": "f886ec91fad914d52c7b59633981003d9741a6f3cc3ceeb8cf8bdcd0560f5bf9",
        "lt surge's jolteon/28": "6c945933d9a80856b761d26411591bc7b18ed7f092ce6df052b44430ed156fd1",
        "erika's kindness/103": "4ceade4a7884e4eb292070d20340df257b75775915dfc2f0c91897ad751ef2a6",
    } },
];
type PhotoCard = { name: string; number: string; set: string };
/** Catalogs differ on punctuation ("Lt. Surge's"), so a name is compared by its letters and digits. */
const photoKey = (card: PhotoCard) => [setKey(card.set), card.name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, ""), card.number.replace(/^0+(?=\d)/, "")].join("/");
const scanUrl = (id: string) => id.startsWith("base1-") ? `https://images.scrydex.com/pokemon/${id}/large` : `https://storage.googleapis.com/images.pricecharting.com/${id}/1600.jpg`;
const shadowlessPhotos = new Map(inspected.flatMap(({ set, total, shadowless = {} }) => Object.entries(shadowless).map(([card, id]) => {
    const [name, number] = card.split("/") as [string, string];
    return [photoKey({ set, name, number: `${number}/${total}` }), scanUrl(id)] as const;
})));
const verifiedPhotos: Record<string, { unlimited: string; first?: string }> = {
    ...Object.fromEntries(inspected.flatMap(({ set, tcgdex, total, unlimited }) => Object.entries(unlimited).map(([card, id]) => {
        const [name, number] = card.split("/") as [string, string];
        return [photoKey({ set, name, number: `${number}/${total}` }), {
            unlimited: scanUrl(id), first: `https://assets.tcgdex.net/en/${tcgdex.replace(/\d+$/, "")}/${tcgdex}/${number}/high.webp` }];
    }))),
    // No stamp and a visible artwork shadow on the English 14/102 scan.
    "base set/raichu/14/102": { unlimited: "https://images.pkmnprices.com/cards/072b5132f453d89a.webp", first: "https://assets.tcgdex.net/en/base/base1/14/high.webp" },
    "fossil/lapras/10/62": { unlimited: fossilLaprasUnlimitedPhoto, first: "https://assets.tcgdex.net/en/base/base3/10/high.webp" },
    "team rocket/darkblastoise/3/82": { unlimited: darkBlastoiseUnlimitedPhoto, first: "https://assets.tcgdex.net/en/base/base5/3/high.webp" },
};

const inspectedShadowless = new Set(shadowlessPhotos.values());
export const isVerifiedCatalogPhoto = (url: string) => inspectedShadowless.has(url) || Object.values(verifiedPhotos).some(photo => photo.unlimited === url || photo.first === url);

const EDITIONS = ["first-edition", "unlimited", "shadowless"];
export type PhotoEdition = NonNullable<CatalogChoice["imageEdition"]>;
/** The editions a set was printed in. A set printed once has only the standard printing. */
export const editionsOf = (set: string): PhotoEdition[] => !isTwoEditionSet(set) ? ["unlimited"]
    : /^base(?: set)?$/.test(setKey(set)) ? ["first-edition", "shadowless", "unlimited"] : ["first-edition", "unlimited"];
/** The edition key used by our reference library. A modern single-edition card
 * uses the standard printing. "Any edition" is pictured as Unlimited, the ordinary print; an unspecified vintage edition remains open. */
export function referenceEdition(set: string, selected?: string | null, record?: PhotoEdition): PhotoEdition | undefined {
    if (selected && EDITIONS.includes(selected)) return selected as PhotoEdition;
    if (record) return record;
    if (/\bshadowless\b/i.test(set)) return "shadowless";
    if (/\b(?:first|1st)[ -]+edition\b/i.test(set)) return "first-edition";
    if (/\bunlimited\b/i.test(set) || !isTwoEditionSet(set)) return "unlimited";
    if (selected === "any") return "unlimited";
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
    const verified = verifiedFor(card), shadowless = wanted === "shadowless" && shadowlessPhotos.get(photoKey(card));
    if (shadowless) return shadowless;
    if (verified && wanted === "unlimited") return verified.unlimited;
    if (verified?.first && wanted === "first-edition") return verified.first;
    return card.image && card.imageEdition === wanted ? card.image : null;
}

export const isLibraryImage = (url?: string) => !!url && /^\/catalog\/images\/[a-f0-9]{64}\.webp$/.test(url);
/** A picture kept on the computer the app runs on. */
export const isSavedImage = (url?: string) => !!url && /^\/catalog\/pictures\/[1-9]\d{0,8}$/.test(url);
/** A picture the app serves itself. */
export const isAppImage = (url?: string) => isLibraryImage(url) || isSavedImage(url);

/** The catalog photos worth showing, best first. For a multi-edition card and a selected
 * edition, only photos confirmed to show that edition qualify; otherwise the card tile shows. */
export function catalogPhotosForEdition(card: Pick<CatalogChoice, "name" | "number" | "edition" | "set" | "image" | "fallbackImage" | "imageEdition" | "fallbackImageEdition" | "referenceImage" | "savedImage"> & Partial<Pick<CatalogChoice, "finishes">>, edition: string, finish?: string): string[] {
    const reference = card.referenceImage;
    const selectedFinish = finish && finish !== "any" ? finish : card.finishes?.length === 1 ? card.finishes[0] : undefined;
    const saved = card.savedImage?.edition === referenceEdition(card.set, edition, card.edition) && isSavedImage(card.savedImage?.url) ? [card.savedImage!.url] : [];
    const local = [...reference && reference.edition === referenceEdition(card.set, edition, card.edition) && reference.finish === selectedFinish &&
        isLibraryImage(reference.url) ? [reference.url] : [], ...saved];
    const verified = verifiedFor(card);
    const selected = edition === "any" ? card.edition ?? "any" : edition;
    const shadowless = selected === "shadowless" && shadowlessPhotos.get(photoKey(card));
    if (shadowless) return [...local, shadowless];
    if (verified) {
        if (selected === "unlimited" || selected === "any") return [...local, verified.unlimited];
        if (selected === "first-edition" && verified.first) return [...local, verified.first];
    }
    const twoEditions = isTwoEditionSet(card.set), strict = EDITIONS.includes(selected) && twoEditions;
    // Any edition is pictured as Unlimited, so a photo known to show another edition comes last.
    const order = (shown?: PhotoEdition) => !twoEditions || strict || shown === "unlimited" ? 0 : shown ? 2 : 1;
    return [...local, ...([[card.image, card.imageEdition], [card.fallbackImage, card.fallbackImageEdition]] as const)
        .filter(([url, shown]) => Boolean(url) && !isLibraryImage(url) && (!strict || shown === selected))
        .sort(([, a], [, b]) => order(a) - order(b))
        .map(([url]) => url!)];
}
