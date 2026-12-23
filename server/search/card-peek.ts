import { randomUUID } from "node:crypto";
import type { CardPeek } from "../../shared/card-peek.ts";
import type { CatalogChoice } from "../../shared/search-plan.ts";
import { catalogPhotosForEdition, editionsOf, isLibraryImage, isTwoEditionSet } from "../../shared/catalog-photo.ts";
import { referenceForChoice } from "../db/catalog-images.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { backupCatalogPhoto, resolveCatalog } from "./catalog.ts";
import { labelCatalogPhoto, savedPhotoEdition, type PhotoLabel } from "./catalog-photo-edition.ts";
import { SearchInputError } from "./card-search.ts";

const field = (value: unknown, max: number) => {
    if (value === undefined || value === "") return undefined;
    if (typeof value !== "string" || value.length > max) throw new SearchInputError("Check the card's name, set and number.");
    return value.trim() || undefined;
};

/** The card being typed, for the pictures in the search box's choices. While typing it uses only the free catalog and
 * editions already read. `full`, asked for when the edition choices open, may read a photo's edition once with the AI. */
export function createCardPeek({ catalog = resolveCatalog, backup = backupCatalogPhoto, saved = savedPhotoEdition as PhotoLabel, label = labelCatalogPhoto, reference = referenceForChoice } = {}) {
    return async (input: { name?: unknown; set?: unknown; number?: unknown; full?: unknown }, signal?: AbortSignal): Promise<CardPeek | null> => {
        const name = field(input.name, 120), set = field(input.set, 80), number = field(input.number, 25), full = input.full === "1";
        if (!name || !set && !number) return null;
        return withProviderContext({ searchId: randomUUID() }, async () => {
            const found = await catalog({ name, set, number }, { signal, ...(!full && { preferred: null }) });
            // Two cards that fit are the picker's question. A picture here would be a guess.
            if (found.status !== "matched" || found.candidates.length !== 1) return null;
            let card = found.candidates[0]!;
            if (isTwoEditionSet(card.set)) {
                const read = async (url?: string) => url ? await (full ? label : saved)(url, card.set, signal).catch(() => null) ?? undefined : undefined;
                const fallbackImage = card.fallbackImage ?? (full ? await backup(card, signal).catch(() => undefined) : undefined);
                const [imageEdition, fallbackImageEdition] = await Promise.all([card.imageEdition ?? read(card.image), card.fallbackImageEdition ?? read(fallbackImage)]);
                card = { ...card, imageEdition, fallbackImage, fallbackImageEdition };
            }
            signal?.throwIfAborted();
            return peekOf(card, reference);
        });
    };
}

function peekOf(card: CatalogChoice, reference: typeof referenceForChoice): CardPeek {
    const { catalogId, name, set, number, year, finishes, edition } = card;
    const photos: CardPeek["photos"] = {}, scans: CardPeek["scans"] = [];
    for (const each of edition ? [edition] : editionsOf(set)) {
        const urls = catalogPhotosForEdition(card, each).filter(url => !isLibraryImage(url));
        if (urls.length) photos[each] = urls;
        for (const finish of finishes) {
            const url = reference(card, each, finish).referenceImage?.url;
            if (url) scans.push({ edition: each, finish, url });
        }
    }
    const known = Object.entries(photos)[0] as [NonNullable<typeof edition>, string[]] | undefined;
    const url = card.image ?? card.fallbackImage ?? known?.[1][0];
    const shows = url && Object.entries(photos).find(([, urls]) => urls!.includes(url))?.[0] as typeof edition;
    return { catalogId, name, set, number, year, finishes, ...(edition && { edition }), ...(url && { art: { url, ...(shows && { edition: shows }) } }), photos, scans };
}
export const cardPeek = createCardPeek();
