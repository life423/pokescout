import { normalizedPhoto } from "../../shared/listing-evidence.ts";
import type { CardPrinting } from "../../shared/market-value.ts";
import { priceVariants } from "../pricing/printing-variants.ts";
import { titleEdition } from "./printing.ts";
import type { MarketAsk } from "./market-models.ts";
import { money } from "./money.ts";

export interface Copy { id: string; seller: string; photos: readonly string[] }

export interface ObservedAsk extends MarketAsk, Copy {
    printing: CardPrinting;
    language: string;
    /** Our photo check called it Mint. Its band is still NM, because sales never separate the two. */
    mint?: boolean;
    destination: string;
    currency: string;
    source: "final-read" | "summary";
    format: "fixed" | "auction";
    available: boolean;
    /** When the item first went on sale, when eBay says so. */
    listedAt?: string | null;
    /** Includes separate front and back, no unresolved issues or seller disagreement. */
    photoVerified: boolean;
    /** Latest time at which price, availability AND all eligibility evidence were known. */
    observedAt: string | null;
}

export function utc(value: string | null) {
    if (!value || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value)) return NaN;
    const time = Date.parse(value);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value.slice(0, 10) ? time : NaN;
}

export function same(a: CardPrinting, b: CardPrinting) {
    return JSON.stringify(printingKey(a)) === JSON.stringify(printingKey(b));
}
/** The app leaves the edition empty on an ordinary printing (printingFrom); printing.ts reads that as Unlimited too. */
export const editionOf = (p: CardPrinting) => p.edition ?? "unlimited";
export function resolved(p: CardPrinting) {
    // Shadowless, Jungle and Fossil commons have price rows that name only the edition. printingFrom settles those as non-holo.
    const bare = /^(?:(1st|first) edition|unlimited)$/i.exec(p.variant.trim());
    const variant = bare && p.finish === "non-holo" ? { finish:p.finish, first:!!bare[1] } : priceVariants({ prices:[{variant:p.variant}] })[0];
    if (!variant || variant.finish !== p.finish) return false;
    // printingFrom uses separate first-edition and unlimited variants on a
    // Shadowless catalog record. Its unlimited label means shadowless here.
    const shadow = p.set === "Base Set (Shadowless)";
    const edition = variant.first ? "first-edition" : shadow ? "shadowless" : "unlimited";
    return Number.isSafeInteger(p.cardId) && p.cardId > 0 && p.catalogId === "pkmnprices-" + p.cardId &&
        [p.name,p.number,p.set].every(v => v.trim()) && editionOf(p) === edition &&
        (shadow || !titleEdition(p.set) || titleEdition(p.set) === edition);
}
export function printingKey(p: CardPrinting) {
    return [p.catalogId, p.cardId, p.set, p.name, p.number, editionOf(p), p.finish, p.variant];
}
export function item(id: string | null) {
    return id?.trim().match(/^(?:v1\|(\d{9,15})\|0|(\d{9,15}))$/)?.slice(1).find(Boolean) ?? "";
}

// Never resolve a disagreement by choosing whichever record arrived first.
export function consistent<T>(rows: T[], keys: (row: T) => string[], signature: (row: T) => unknown) {
    const known = new Map<string, string | null>();
    for (const row of rows) {
        const value = JSON.stringify(signature(row));
        for (const key of keys(row)) {
            known.set(key, !known.has(key) || known.get(key) === value ? value : null);
        }
    }
    return rows.filter(row => keys(row).every(key => known.get(key) !== null));
}

function hashes(c: Copy) {
    return [...new Set(c.photos.map(x => normalizedPhoto(x.trim())).filter(Boolean))].sort();
}
export function usableCopy(c: Copy) {
    return !!item(c.id) && !!c.seller.trim() && hashes(c).length >= 2;
}

export function currentOffers(p: CardPrinting, rows: readonly ObservedAsk[], cutoff: number,
    destination: string, subject?: Copy, { maxAge = 300_000, searchPage = false } = {}) {
    const known = rows.filter(a => item(a.id) && utc(a.observedAt) <= cutoff && utc(a.quotedAt) <= utc(a.observedAt) &&
        cutoff - utc(a.quotedAt) <= maxAge && a.destination === destination);
    const exclude = new Set(known.map(a => item(a.id)));
    if (subject) exclude.add(item(subject.id));
    const unique = consistent(known, a => [item(a.id)], a =>
        [a.seller.trim().toLowerCase(), a.price, a.total, a.shipping, a.quotedAt, a.band, a.mint, a.eligible, a.language,
            a.available, a.photoVerified, a.format, a.currency, a.source, printingKey(a.printing), hashes(a)]);
    // Do not choose a winner among copies sharing any photo, even across sellers.
    const owners = new Map<string, Set<string>>();
    for (const row of subject ? [...known, subject] : known) for (const hash of hashes(row)) {
        const ids = owners.get(hash) ?? new Set<string>();
        ids.add(item(row.id));
        owners.set(hash, ids);
    }
    const offers = unique.filter(a => destination.trim() && usableCopy(a) && same(a.printing,p) &&
        a.language === "en" && a.format === "fixed" && (a.source === "final-read" || searchPage) && a.currency === "USD" &&
        a.available === true && a.photoVerified === true && a.eligible === true && a.id.trim() &&
        hashes(a).every(h => owners.get(h)?.size === 1) && money(a.price) && money(a.total) &&
        (a.shipping === 0 || money(a.shipping))).map(a => ({ ...a, id:item(a.id), seller:a.seller.trim().toLowerCase() }));
    // A market estimate has no subject. Reserved sentinel values cannot be real item IDs.
    const omit = subject ? { id:item(subject.id), seller:subject.seller } : { id:"<market>", seller:"<market>" };
    return { offers, exclude, omit };
}
