import { randomUUID } from "node:crypto";
import type { CardPeek } from "../../../shared/card-peek.ts";
import type { CatalogChoice } from "../../../shared/search-plan.ts";
import { catalogPhotosForEdition, editionsOf, isLibraryImage, isTwoEditionSet } from "../../../shared/catalog-photo.ts";
import { compareCardNumbers } from "../../../shared/card-number.ts";
import { plainText } from "../../../shared/text.ts";
import { referenceForChoice } from "../../db/catalog-images.ts";
import { savedPictures } from "../../db/saved-card-pictures.ts";
import { withProviderContext } from "../../lib/provider-context.ts";
import { backupCatalogPhoto, resolveCatalog } from "./catalog.ts";
import { labelCatalogPhoto, savedPhotoEdition, type PhotoLabel } from "./catalog-photo-edition.ts";
import { SearchInputError } from "../card-search.ts";

const field = (value: unknown, max: number) => {
    if (value === undefined || value === "") return undefined;
    if (typeof value !== "string" || value.length > max) throw new SearchInputError("Check the card's name, set and number.");
    return value.trim() || undefined;
};

/** The card being typed, for the pictures in the search box's choices. While typing it uses only the free catalog and
 * editions already read. `full`, asked for when choices that show the card open, may read a photo's edition once with the AI. */
export function createCardPeek({ catalog = resolveCatalog, backup = backupCatalogPhoto, saved = savedPhotoEdition as PhotoLabel, label = labelCatalogPhoto, reference = referenceForChoice, kept = savedPictures.lookup } = {}) {
    return async (input: { name?: unknown; set?: unknown; number?: unknown; full?: unknown }, signal?: AbortSignal): Promise<CardPeek | null> => {
        const name = field(input.name, 120), set = field(input.set, 80), number = field(input.number, 25), full = input.full === "1";
        if (!name || !set && !number) return null;
        return withProviderContext({ searchId: randomUUID(), feature: "card-preview" }, async () => {
            const records = async (free: boolean) => {
                const found = await catalog({ name, set, number }, { signal, ...(free && { preferred: null }) });
                // Two cards that fit are the picker's question. A picture here would be a guess.
                return (!found.truncated || set && number) && ["matched", "ambiguous"].includes(found.status) && oneCard(found.candidates) ? found.candidates : null;
            };
            const cards = full && await records(false) || await records(true);
            if (!cards) return null;
            const read = async (url: string | undefined, set: string) => url ? await (full ? label : saved)(url, set, signal).catch(() => null) ?? undefined : undefined;
            const checked = await Promise.all(cards.map(async card => {
                if (!isTwoEditionSet(card.set)) return card;
                const fallbackImage = card.fallbackImage ?? (full ? await backup(card, signal).catch(() => undefined) : undefined);
                const [imageEdition, fallbackImageEdition] = await Promise.all([card.imageEdition ?? read(card.image, card.set), card.fallbackImageEdition ?? read(fallbackImage, card.set)]);
                return { ...card, imageEdition, fallbackImage, fallbackImageEdition };
            }));
            signal?.throwIfAborted();
            return peekOf(checked, reference, kept);
        });
    };
}

/** Whether the choices are one card: PKMNPrices files some of its printings apart, such as "Base Set" and "Base Set (Shadowless)". */
export function oneCard([first, ...rest]: CatalogChoice[]) {
    return Boolean(first) && new Set([first, ...rest].map(card => card!.edition)).size === rest.length + 1 && rest.every(card => plainText(card.name) === plainText(first!.name) &&
        isTwoEditionSet(card.set) && isTwoEditionSet.key(card.set) === isTwoEditionSet.key(first!.set) && compareCardNumbers(card.number, first!.number) === true);
}

function peekOf(cards: CatalogChoice[], reference: typeof referenceForChoice, kept: typeof savedPictures.lookup): CardPeek {
    // The record that names no edition stands for the card; the others add their own edition's pictures.
    const main = cards.find(card => !card.edition) ?? cards[0]!, { catalogId, name, set, number, year } = main;
    const edition = cards.length === 1 ? main.edition : undefined, finishes = [...new Set(cards.flatMap(card => card.finishes))];
    const photos: CardPeek["photos"] = {}, scans: CardPeek["scans"] = [], records: CardPeek["records"] = {};
    for (const each of edition ? [edition] : editionsOf(set)) {
        const saved = kept(main, each), urls = [...new Set([...saved ? [saved] : [], ...cards.flatMap(card => catalogPhotosForEdition(card, each))])].filter(url => !isLibraryImage(url));
        if (urls.length) photos[each] = urls;
        const own = cards.find(card => card.edition === each);
        if (own && own !== main) records[each] = own.catalogId;
        for (const finish of finishes) {
            const url = cards.map(card => reference(card, each, finish).referenceImage?.url).find(Boolean);
            if (url) scans.push({ edition: each, finish, url });
        }
    }
    const url = main.image ?? main.fallbackImage ?? Object.values(photos)[0]?.[0];
    const shows = url && Object.entries(photos).find(([, urls]) => urls!.includes(url))?.[0] as typeof edition;
    return { catalogId, name, set, number, year, finishes, ...(edition && { edition }), ...(url && { art: { url, ...(shows && { edition: shows }) } }), photos, scans,
        ...(Object.keys(records).length && { records }) };
}
export const cardPeek = createCardPeek();
