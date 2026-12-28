import { randomUUID } from "node:crypto";
import type { CatalogQuery, CatalogResolution } from "./catalog.ts";
import type { CatalogChoice } from "../../../shared/search-plan.ts";
import { compareCardNumbers, normalizeCardNumber } from "../../../shared/card-number.ts";
import { catalogSetName, knownExpansionName, setKey, setsAgree, setSearchNames } from "../../../shared/sets.ts";
import { alwaysFoil, sameCatalogName } from "../../identity/catalog-name.ts";
import { getProviderContext, withProviderContext } from "../../lib/provider-context.ts";
import { withPriceResearchSignal } from "../../pricing/research-budget.ts";
import { priceVariants, type PriceVariant } from "../../pricing/printing-variants.ts";
import { pkmnPricesGet } from "../../pricing/pkmnprices.ts";
import { ProviderError } from "../../lib/http.ts";

const MAX_CARDS = 8;
/** Rows to read when the number is known. Popular cards share it with many reprints: Pikachu 58/102 alone fills a page of 8. */
const NUMBER_ROWS = 24;
type RecordValue = Record<string, any>;
const object = (value: unknown): value is RecordValue => value !== null && typeof value === "object" && !Array.isArray(value);
const id = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) > 0;
const text = (value: unknown, length = 160): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= length;
const empty = (status: CatalogResolution["status"], truncated = false): CatalogResolution => ({ status, candidates: [], truncated });
export const sameSet = (left: string, right: string) => setKey(left) === setKey(right) || setKey(catalogSetName(left)) === setKey(catalogSetName(right)) ||
    [left, right].every(value => /^(?:celebrations(?: classic collection)?|classic collection)$/.test(setKey(value)));
/** A lookup for a card whose photos are already checked. A name often leaves off the EX or GX printed after it. The set
 * and the full number belong to one card, so with both of them known that word doesn't have to be written. */
export type PriceQuery = CatalogQuery & { formOptional?: boolean;
    /** Only records filed without a set total: Supreme Victors' Garchomp C LV.X is "145", so a search for 145/147 can't return it.
     * The total typed goes unchecked, so the caller offers these as choices or checks the set. */
    totalMissing?: boolean };
export function namesCatalogCard(found: string, query: Pick<PriceQuery, "name" | "set" | "number" | "formOptional">) {
    // A gold star's Delta Species label is the catalog's: no Pokémon has a gold star both with and without it.
    const name = /\bstar\s+\(delta species\)$/i.test(found) ? found.replace(/\s+\(delta species\)$/i, "") : found;
    return sameCatalogName(found, query.name) || sameCatalogName(name, query.name) || Boolean(query.formOptional && query.set && query.number?.includes("/")) &&
        sameCatalogName(name.replace(/[\s-]+(?:ex|gx|v|vmax|vstar|star)$/i, ""), query.name);
}
export interface PkmnCatalogDependencies { get: (path: string) => Promise<unknown> }

/** Provider-documented reference CDN only; never an arbitrary remote image. */
export function pkmnCatalogImage(value: unknown): string | undefined {
    if (!text(value, 500)) return undefined;
    try {
        const url = new URL(value);
        return url.protocol === "https:" && url.hostname === "images.pkmnprices.com" && !url.port && !url.username && !url.password && !url.search && !url.hash &&
            /^\/cards\/(?:\d+|[a-f0-9]{16}|[a-f0-9]{20})\.(?:jpg|jpeg|png|webp)$/i.test(url.pathname) ? url.href : undefined;
    } catch { return undefined; }
}
function page(value: unknown, limit = MAX_CARDS) {
    if (!object(value) || !Array.isArray(value.data) || value.data.length > limit || !object(value.pagination) ||
        !Number.isSafeInteger(value.pagination.total) || value.pagination.total < 0 || !Number.isSafeInteger(value.pagination.total_pages) || value.pagination.total_pages < 0)
        throw new ProviderError("The card catalog returned invalid pagination.");
    // nosemgrep: ajinabraham.njsscan.generic.logic_bypass.node_logic_bypass -- provider pagination, not an access decision
    return { rows: value.data as unknown[], truncated: value.pagination.total > value.data.length || value.pagination.total_pages > 1 || Boolean(value.pagination.next_cursor) };
}
function card(value: unknown): value is RecordValue {
    return object(value) && id(value.id) && text(value.name) && text(value.number, 40) && object(value.set) && id(value.set.id) && text(value.set.name);
}
function collectorNumber(value: RecordValue): string | null {
    const local = String(value.number).trim();
    if (!/^[#a-z0-9/ -]+$/i.test(local) || local.split("/").length > 2 || normalizeCardNumber(local)?.number == null) return null;
    const total = value.total_set_number;
    if (total == null || total === "") return local;
    if (!text(total, 40) || !/^[a-z0-9/ -]+$/i.test(total) || total.split("/").length > 2) return null;
    // The provider currently returns a denominator; tolerate its documented
    // full-fraction representation only when the numerator agrees.
    const fraction = total.includes("/") ? total : `${local.split("/")[0]}/${total}`;
    const parsed = normalizeCardNumber(fraction);
    if (parsed?.total == null || compareCardNumbers(local, fraction) !== true) return null;
    return fraction;
}
function sameNumber(expected: string, found: string) {
    const wanted = normalizeCardNumber(expected), actual = normalizeCardNumber(found);
    return compareCardNumbers(expected, found) === true && (wanted?.total == null || actual?.total != null);
}
/** Some catalog titles append their collector ID, e.g. "Ampharos (H1)" or, beside a label, "Zekrom (114 Full Art)" and "Giratina VSTAR (201) (Secret)".
 * Remove only that verified number, never an owner, form or arbitrary label.
 */
export function printedCatalogName(value: RecordValue): string {
    const name = String(value.name).trim();
    const suffix = /\s+\((#?\s*[a-z]{0,5}\d{1,4}[a-z]?(?:\s*\/\s*[a-z]{0,5}\d{1,4}[a-z]?)?)(\s+[a-z][a-z -]*)?\)((?:\s*\([^()]*\))*)$/i.exec(name);
    const number = collectorNumber(value);
    return suffix && number && sameNumber(suffix[1]!, number) ? name.slice(0, suffix.index).trim() + (suffix[2] ? ` (${suffix[2].trim()})` : "") + suffix[3] : name;
}
export function catalogEdition(setName: string): CatalogChoice["edition"] {
    if (/\b(?:1st|first)[ -]+edition\b/i.test(setName)) return "first-edition";
    if (/\bshadowless\b/i.test(setName)) return "shadowless";
    if (/\bunlimited\b/i.test(setName)) return "unlimited";
    return undefined;
}
// Find can use the resolved detail without another provider request. The public
// catalog choice remains unchanged and carries no underlying price rows.
const choices = new WeakMap<CatalogChoice, PriceVariant[]>();
export function saleVariant(card: CatalogChoice, finish: PriceVariant["finish"], edition: string) {
    const variants = choices.get(card);
    if (!variants) return undefined;
    const matches = variants.filter(v => v.finish === finish && v.first === (edition === "first-edition"));
    return matches.length === 1 ? matches[0]!.label : null;
}
function specialPrinting(value: RecordValue) {
    // Only the registered expansion is exempt. A Cosmic Holo title, stamp or pattern still names a special printing.
    const set = knownExpansionName(value.set.name) === "Cosmic Eclipse" ? "" : value.set.name;
    return ["pattern", "stamp", "distribution", "placement", "stamp_number"].some(key => value[key] != null && value[key] !== "") ||
        /\b(?:anniversary|reprint|reproduction|staff|prerelease|stamped|cosmos|cosmic|cracked ice|master ball|poke ?ball|jumbo|pocket)\b/i.test(`${value.name} ${set}`);
}

/** This card's picture, or null when the catalog has none: one short list, one credit a row. */
export async function pkmnPricesPicture({ name, set, number }: { name: string; set: string; number: string }, signal?: AbortSignal,
    { get }: PkmnCatalogDependencies = { get: pkmnPricesGet }): Promise<string | null> {
    const listed = await withPriceResearchSignal(signal, () => get("/cards?" + new URLSearchParams({ name, language: "English", per_page: String(MAX_CARDS), page: "1", number: number.split("/")[0]!.replace(/^0+(?=\d)/, "") })));
    const promo = /\bpromos?\b/i;
    const image = page(listed).rows.filter(card).filter(row => sameCatalogName(printedCatalogName(row), name) && compareCardNumbers(collectorNumber(row), number) === true && !specialPrinting(row) &&
        (sameSet(row.set.name, set) || setsAgree(row.set.name, set) || promo.test(row.set.name) && promo.test(set))).map(row => pkmnCatalogImage(row.image_url)).find(Boolean);
    return image ?? null;
}

/** Search metadata only. Prices establish available finish labels, never a deal verdict.
 * Official contract: https://www.pkmnprices.com/docs/cards and /openapi.json.
 * All calls go through the existing cached, accounted transport under one scope.
 */
export async function resolvePkmnPricesCatalog(query: PriceQuery, signal?: AbortSignal,
    dependencies: PkmnCatalogDependencies = { get: pkmnPricesGet }): Promise<CatalogResolution | null> {
    // PKMNPrices does not expose a release-year field or year search. Avoid a
    // paid broad name page that cannot answer this query; TCGdex can resolve it.
    if (query.year && !query.set && !query.number) return null;
    const searchId = getProviderContext().searchId ?? randomUUID();
    return withProviderContext({ searchId }, () => withPriceResearchSignal(signal, async () => {
        signal?.throwIfAborted();
        const get = async (path: string) => {
            signal?.throwIfAborted();
            const value = await dependencies.get(path);
            signal?.throwIfAborted();
            return value;
        };
        let truncated = false;
        let setIds: number[] | undefined;
        const setDetails = new Map<number, RecordValue>();
        // A full card fraction targets the small candidate set without paying
        // for a separate set search. Set-only searches need a targeted set ID.
        if (query.set && !query.number) {
            for (const name of setSearchNames(query.set)) {
                const sets = page(await get("/sets?" + new URLSearchParams({ name, language: "English", per_page: String(MAX_CARDS), page: "1" })));
                truncated ||= sets.truncated;
                setIds = [...new Set(sets.rows.filter(value => object(value) && id(value.id) && text(value.name) && value.language === "English" && sameSet(value.name, query.set!))
                    .map(value => { const set = value as RecordValue; setDetails.set(set.id, set); return set.id as number; }))];
                if (setIds.length) break;
            }
            if (!setIds?.length) return empty(truncated ? "ambiguous" : "not-found", truncated);
        }
        const candidates: CatalogChoice[] = [];
        const buckets = setIds ?? [undefined];
        // The catalog lists a name in its own id order, not by release, and only the first
        // page fits: "Lugia" has 56 cards and Neo Genesis is 31st. A holo search with no set
        // or number asks for holo rares first, where the classic printings are.
        const holoFirst = query.finish === "holo" && !query.set && !query.number;
        const perPage = query.number ? NUMBER_ROWS : Math.max(1, Math.floor(MAX_CARDS / buckets.length));
        for (const setId of buckets) {
            const params = new URLSearchParams({ name: query.name, language: "English", per_page: String(perPage), page: "1" });
            if (setId) params.set("set_id", String(setId));
            if (query.number) {
                const parts = query.number.trim().replace(/^#/, "").split("/");
                params.set("number", parts[0]!.replace(/^0+(?=\d)/, ""));
                if (parts[1] && !query.totalMissing) params.set("total_set_number", parts[1].replace(/^0+(?=\d)/, ""));
            }
            if (holoFirst) params.set("rarity", "Holo Rare");
            let listed = page(await get("/cards?" + params), perPage);
            // A holo the catalog labels with another rarity is still found by name alone.
            if (holoFirst && !listed.rows.length) {
                params.delete("rarity");
                listed = page(await get("/cards?" + params), perPage);
            }
            // "Charizard-EX" is filed as "Charizard EX", and the catalog matches a name as written.
            const spaced = query.name.replace(/-(?=(?:ex|gx)$)/i, " ");
            if (!listed.rows.length && spaced !== query.name) {
                params.set("name", spaced);
                listed = page(await get("/cards?" + params), perPage);
            }
            // "H9/H32" is filed as "H09/H32": the catalog matches a number as written.
            const short = /^([a-z]+)(\d)$/i.exec(params.get("number") ?? "");
            if (!listed.rows.length && short) {
                params.set("number", `${short[1]}0${short[2]}`);
                listed = page(await get("/cards?" + params), perPage);
            }
            truncated ||= listed.truncated;
            for (const brief of listed.rows) {
                if (!card(brief)) throw new ProviderError("The card catalog returned invalid card identity.");
                if (!namesCatalogCard(printedCatalogName(brief), query) || query.set && !sameSet(brief.set.name, query.set) || specialPrinting(brief)) continue;
                const edition = catalogEdition(brief.set.name);
                if (query.edition && query.edition !== "any" && edition && edition !== query.edition) continue;
                const number = collectorNumber(brief);
                if (!number || query.number && !(query.totalMissing ? normalizeCardNumber(number)?.total == null && compareCardNumbers(query.number, number) === true
                    : sameNumber(query.number, number))) continue;
                if (candidates.some(value => value.catalogId === `pkmnprices-${brief.id}`)) continue;
                if (candidates.length === MAX_CARDS) { truncated = true; break; }
                let set = setDetails.get(brief.set.id);
                if (!set) {
                    const fetched = await get(`/sets/${brief.set.id}`);
                    if (!object(fetched) || fetched.id !== brief.set.id || !text(fetched.name) || typeof fetched.language !== "string")
                        throw new ProviderError("The card catalog returned invalid set identity.");
                    set = fetched; setDetails.set(brief.set.id, set);
                }
                if (set.language !== "English" || setKey(set.name) !== setKey(brief.set.name) || catalogEdition(set.name) !== edition) continue;
                const detailed = await get(`/cards/${brief.id}?currency=usd`);
                const detailNumber = card(detailed) ? collectorNumber(detailed) : null;
                if (!card(detailed) || detailed.id !== brief.id || detailed.set.id !== brief.set.id || !sameCatalogName(printedCatalogName(detailed), printedCatalogName(brief)) ||
                    setKey(detailed.set.name) !== setKey(brief.set.name) || catalogEdition(detailed.set.name) !== edition ||
                    !detailNumber || !sameNumber(number, detailNumber) || !sameNumber(detailNumber, number) || specialPrinting(detailed))
                    throw new ProviderError("The card catalog returned conflicting card details.");
                const variants = priceVariants(detailed);
                // One stray plain price on Milotic ex 96/106 made a search ask which finish was meant.
                const knownFinishes = [...new Set(variants.map(v => v.finish))].filter((finish, _, all) => finish !== "non-holo" || !all.includes("holo") || !alwaysFoil(printedCatalogName(detailed)));
                if (query.finish && query.finish !== "any" && knownFinishes.length && !knownFinishes.includes(query.finish)) continue;
                const image = pkmnCatalogImage(detailed.image_url ?? brief.image_url);
                const choice: CatalogChoice = { catalogId: `pkmnprices-${brief.id}`, provider: "PKMNPrices", name: printedCatalogName(detailed), set: set.name, number,
                    year: null, finishes: knownFinishes, ...(edition && { edition }), ...(image && { image }), sourceUrl: `https://api.pkmnprices.com/v1/cards/${brief.id}` };
                choices.set(choice, variants);
                candidates.push(choice);
            }
        }
        return { status: candidates.length === 1 && !truncated ? "matched" : candidates.length || truncated ? "ambiguous" : "not-found", candidates, truncated };
    }));
}
