import { randomUUID } from "node:crypto";
import { plainText } from "../../../shared/text.ts";
import { setPicks, shownCard, shownPicks, type CardPrinting } from "../../../shared/card-sets.ts";
import { canonicalCatalogName } from "../../identity/catalog-name.ts";
import { BASE, cardNumber, catalogDefaults, catalogImage, list, page, type CatalogDependencies } from "./catalog.ts";
import { pkmnPricesPicture } from "./pkmnprices-catalog.ts";
import { SearchInputError } from "../card-search.ts";
import { backupScan, deadPictureScan } from "./backup-scans.ts";
import { withProviderContext } from "../../lib/provider-context.ts";

const FIRST_YEAR = 1999, SET_HOURS = 24 * 7, CARD_HOURS = 24 * 7, MAX_CARDS = 500;
export interface SetInfo { id: string; name: string; year: number; cardCount?: { official?: number; total?: number } }
export type Dependencies = Pick<CatalogDependencies, "fetch"> & {
    read: (key: string, maxAgeHours: number) => Promise<unknown>; write: (key: string, value: unknown) => Promise<void>; now: () => Date };

/** Filled in after the saved answer is read, so answers saved without a picture get one too. */
export const pictured = (card: CardPrinting): CardPrinting => { const scan = card.image ? deadPictureScan(card.image) : backupScan(card.id); return scan ? { ...card, image: scan.small } : card; };

export const setDefaults: Dependencies = { ...catalogDefaults, write: catalogDefaults.write as Dependencies["write"], now: () => new Date() };
/** Every printed English set by its id, oldest first. */
export function createSetReader({ fetch, read, write, now }: Dependencies = setDefaults) {
    let loading: Promise<Map<string, SetInfo>> | null = null;
    /** The catalog's card list names no set or year, so the sets are read once a week: one short list for each year. */
    async function readSets(signal: AbortSignal) {
        const last = now().getUTCFullYear(), key = `tcgdex:set-years:v2:${last}`;
        const saved = await read(key, SET_HOURS) as SetInfo[] | null;
        if (Array.isArray(saved) && saved.length) return new Map(saved.map(set => [set.id, set]));
        const pocket = await fetch(`${BASE}series/tcgp`, signal) as { sets?: { id: string }[] };
        // Cards of the phone game can't be bought.
        const digital = new Set((pocket.sets ?? []).map(set => set.id));
        const years = Array.from({ length: last - FIRST_YEAR + 1 }, (_, index) => FIRST_YEAR + index), sets: SetInfo[] = [];
        for (let at = 0; at < years.length; at += 6) sets.push(...(await Promise.all(years.slice(at, at + 6).map(async year =>
            list(await fetch(page("sets", { releaseDate: String(year) }, 100), signal)).map(({ id, name, cardCount }) => ({ id, name, year, cardCount: { official: cardCount?.official, total: cardCount?.total } }))))).flat());
        const printed = sets.filter(set => !digital.has(set.id));
        if (printed.length) await write(key, printed);
        return new Map(printed.map(set => [set.id, set]));
    }
    return () => loading ??= readSets(AbortSignal.timeout(20_000)).finally(() => { loading = null; });
}
export const allSets = createSetReader();

/** Every English set a named card is in, oldest first, from the free catalog. It never asks a paid one. */
export function createCardSets(dependencies: Dependencies = setDefaults, setsById = createSetReader(dependencies)) {
    const { fetch, read, write } = dependencies;
    return async (input: { name?: unknown }, signal: AbortSignal = AbortSignal.timeout(10_000)): Promise<CardPrinting[]> => {
        const name = typeof input.name === "string" ? input.name.trim() : "", wanted = canonicalCatalogName(name).split(" ").filter(Boolean);
        if (name.length > 120) throw new SearchInputError("Check the card's name.");
        if (plainText(name).length < 3) return [];
        const key = `tcgdex:name-printings:v1:${wanted.join(" ")}`, saved = await read(key, CARD_HOURS);
        if (Array.isArray(saved)) return saved.map(pictured);
        // The longest word finds the cards; the rest of the name is checked here.
        const token = (name.match(/[\p{L}\p{N}'’]+/gu) ?? [name]).sort((a, b) => b.length - a.length)[0]!;
        const [sets, briefs] = await withProviderContext({ searchId: randomUUID() }, () => Promise.all([setsById(), fetch(page("cards", { name: token }, MAX_CARDS), signal).then(list)]));
        const cards = briefs.flatMap((card): CardPrinting[] => {
            const local = String(card.localId ?? ""), set = card.id.endsWith(`-${local}`) ? sets.get(card.id.slice(0, -local.length - 1)) : undefined;
            const words = canonicalCatalogName(card.name).split(" ");
            if (!local || !set || !wanted.every(word => words.includes(word))) return [];
            const image = catalogImage(card.image, false);
            return [{ id: card.id, name: card.name, set: set.name, year: set.year, number: cardNumber({ ...card, localId: local }, set), ...(image && { image }), exact: words.join(" ") === wanted.join(" ") }];
        });
        const order = [...sets.keys()];
        const setOf = (card: CardPrinting) => order.findIndex(id => card.id.startsWith(`${id}-`) && sets.get(id)!.name === card.set);
        cards.sort((a, b) => a.year - b.year || setOf(a) - setOf(b) || a.number.localeCompare(b.number, "en", { numeric: true }));
        // A half-typed name fits no card, and isn't worth keeping.
        if (cards.length) await write(key, cards);
        return cards.map(pictured);
    };
}
export const cardSets = createCardSets(setDefaults, allSets);

const PICTURES = 24, AT_ONCE = 4;
/** Pictures from the second catalog for the sets shown without one: an address, or null when it has none either. A card
 * whose lookup failed or ran out of time is left out, so it is never taken for a missing picture. */
export function createSetPictures({ sets = cardSets, picture = pkmnPricesPicture, read = catalogDefaults.read as Dependencies["read"], write = catalogDefaults.write as Dependencies["write"], wait = 12_000 } = {}) {
    return async (input: { name?: unknown }, signal?: AbortSignal): Promise<Record<string, string | null>> => {
        const until = AbortSignal.any([AbortSignal.timeout(wait), ...(signal ? [signal] : [])]);
        const waiting = shownPicks(setPicks(await sets(input, until))).filter(pick => !pick.image).slice(0, PICTURES).map(shownCard), pictures: Record<string, string | null> = {};
        await withProviderContext({ searchId: randomUUID(), feature: "set-pictures" }, () => Promise.all(Array.from({ length: AT_ONCE }, async () => {
            for (let card = waiting.shift(); card && !until.aborted; card = waiting.shift()) try {
                const key = `pkmnprices:set-picture:v1:${card.id}`, saved = await read(key, CARD_HOURS) as { url: string | null } | null;
                const url = saved ? saved.url : await picture(card, until);
                if (!saved) await write(key, { url });
                pictures[card.id] = url;
            } catch { /* Left out: this lookup proves nothing. */ }
        })));
        return pictures;
    };
}
export const setPictures = createSetPictures();
