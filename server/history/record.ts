import { createHash } from "node:crypto";
import { assertCosts, assertTargets } from "../../shared/calculators/costs.ts";
import { bestCards, cardFlips, FLIP_DEFAULTS, type FlipListing, type FlipMarket, type FlipSettings } from "../../shared/calculators/market.ts";
import type { AuctionEvent, AuctionRequest } from "../../shared/auctions/types.ts";
import { conditionNames, type CardSearchRequest, type CardSearchResponse, type SearchListing } from "../../shared/card-search.ts";
import { conditionAreas, conditionSummary, copyPhotos, sellerCaution } from "../../shared/copy-evidence.ts";
import { dealCriteriaKey } from "../../shared/deals.ts";
import type { HistoryEntry, PastCopy, PastSearch } from "../../shared/history.ts";
import { normalizedPhoto } from "../../shared/listing-evidence.ts";
import { mixedPrice, targetLabel, type CardValue } from "../../shared/market-value.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import { rankOffers, type WorkflowOutcome } from "../../shared/search-pipeline.ts";
import { sellerKey } from "../db/observations.ts";

// Turns a finished result into what a person's history keeps: a line for the list, the result without its eBay
// copies, and the copies on their own with the seller's fingerprint. A copy whose seller isn't known is left out,
// because an eBay account deletion could never find it again.

/** `card` is the flip card the copy belongs to. */
export interface SavedCopy { seller: string; /** When eBay was read. */ readAt: string; copy: PastCopy | { card: string; listing: FlipListing } }
export interface SavedSearch { entry: HistoryEntry; search: PastSearch; copies: SavedCopy[]; /** Copies from earlier saves of this search: kept as collected data, never shown. */ replaced?: SavedCopy[] }

const cents = (dollars: number | null | undefined) => dollars == null ? null : Math.round(dollars * 100);
const line = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(" · ");
/** Sellers' photos go with their copies, never with the card. */
const catalogImage = (url: string | null | undefined) => {
    try { return url && !/(^|\.)ebayimg\.com$/i.test(new URL(url).hostname) ? url : null; } catch { return url?.startsWith("/") ? url : null; }
};

const EDITIONS: Record<string, string> = { "first-edition": "1st Edition", shadowless: "Shadowless", unlimited: "Unlimited" };
const FINISHES: Record<string, string> = { "reverse-holo": "Reverse holo", "non-holo": "Non-holo" };

/** What was asked for, in the list's words. */
const asked = ({ set, number, edition, finish, condition, grader, grade }: CardSearchRequest, card?: { set?: string; number?: string }) =>
    line(set || card?.set, number || card?.number, EDITIONS[edition ?? ""], FINISHES[finish ?? ""], grader && grader !== "raw" ? `${grader} ${grade ?? ""}`.trim() : condition && condition !== "any" && conditionNames[condition]);

const SETTLED = new Set(["complete", "partial", "limited", "no-eligible", "no-listings"]);
/** The photos and findings the open listing showed, so a reopened search needs no new check to look at them again. */
export function evidence(listing: SearchListing, review: ListingReview | undefined): Pick<PastCopy, "photos" | "notes"> {
    const slab = review?.slabLabel, assessment = slab ? undefined : review?.conditionAssessment, { urls, captions, places } = copyPhotos(listing, review, assessment, slab);
    const warning = slab ? slab.holderWarning ?? null : sellerCaution(listing, review, assessment);
    return { ...(urls.length && { photos: urls.map(url => { const caption = captions[normalizedPhoto(url)]; return { url, ...(caption && { caption }) }; }) }),
        ...((assessment || warning) && { notes: { summary: assessment ? conditionSummary(assessment) : null, warning, areas: conditionAreas(assessment).map(({ photoIndices, ...row }) => ({ ...row, photos: places(photoIndices).found })) } }) };
}
/** Null while the search still waits for the person to choose a printing. */
export function findRecord(searchId: string, data: CardSearchResponse, outcome: WorkflowOutcome, at: Date): SavedSearch | null {
    if (!SETTLED.has(outcome.status)) return null;
    const { criteria } = outcome;
    const picks = rankOffers(data, outcome.reviews, criteria, true, outcome.evaluation).recommendations;
    const copies = picks.flatMap(({ listing }): SavedCopy[] => {
        const seller = sellerKey(listing.seller), review = outcome.reviews[listing.id]?.result, slab = review?.slabLabel, seen = review?.conditionAssessment;
        return seller && listing.total !== null ? [{ seller, readAt: listing.checkedAt, copy: { ...(!slab && { assessedBack: true as const }), itemId: listing.id, title: listing.title, url: listing.url, imageUrl: listing.images?.[0] ?? listing.image,
            condition: seen?.condition ?? null, ...(listing.condition && { sellerCondition: listing.condition }), psa: seen?.grade ?? null, cgc: seen?.cgcGrade ?? null, slab: slab ? `${slab.grader} ${slab.grade}` : null, totalCents: cents(listing.total)!, ...(listing.sourceFingerprint && { fingerprint: listing.sourceFingerprint }), ...evidence(listing, outcome.reviews[listing.id]?.result) } }] : [];
    });
    const card = outcome.groups.find(group => group.criteria.number === criteria.number && group.criteria.set === criteria.set)?.card ?? outcome.groups[0]?.card;
    return {
        entry: { id: searchId, kind: "find", at: at.toISOString(), name: card?.name ?? criteria.name, imageUrl: catalogImage(card?.referenceImage?.url ?? card?.image),
            detail: asked(criteria, card),
            result: { kind: "find", bestCents: cents(picks[0]?.listing.total), copies: picks.length } },
        search: { kind: "find", criteria, searched: data.searched, complete: outcome.status !== "partial" && outcome.status !== "limited", copies: [] },
        copies,
    };
}

/** An auction search that ran to an answer. */
export function auctionRecord(id: string, { criteria, catalogId, windowHours }: AuctionRequest, { shown, stopped }: Extract<AuctionEvent, { type: "done" }>, at: Date): SavedSearch {
    return {
        entry: { id, kind: "find", at: at.toISOString(), name: criteria.name, imageUrl: null, detail: asked(criteria), result: { kind: "auctions", auctions: shown, windowHours } },
        search: { kind: "auctions", criteria, catalogId, windowHours, auctions: shown, complete: stopped === null },
        copies: [],
    };
}

const dollars = (amount: number) => amount.toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: Number.isInteger(amount) ? 0 : 2 });
/** An entry of its own with everything its search asked for, read from the search itself so older ones have it too. The catalog
 * card behind an auction search isn't part of it: that only decides which past sales its price guesses came from, and those aren't kept. */
export function withAsked(entry: HistoryEntry, search: PastSearch | null): HistoryEntry {
    if (search?.kind !== "auctions" && search?.kind !== "unfinished" || !search.criteria) return entry;
    const { finish, year, minPrice, maxPrice } = search.criteria;
    const range = minPrice != null && maxPrice != null ? `${dollars(minPrice)} to ${dollars(maxPrice)}` : maxPrice != null ? `Up to ${dollars(maxPrice)}` : minPrice != null ? `From ${dollars(minPrice)}` : null;
    const limits = line(finish === "holo" && "Holo", !!year && String(year), range);
    return { ...entry, ...(limits && { limits }), ...(search.kind === "auctions" && search.windowHours && { same: JSON.stringify([dealCriteriaKey(search.criteria), search.windowHours]) }) };
}

const day = (at: Date) => at.toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
/** The same id for the same thing, in the form the database wants. */
function stableId(...parts: unknown[]): string {
    const hex = createHash("sha256").update(JSON.stringify(parts)).digest("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
export const unfinishedId = (criteria: CardSearchRequest) => stableId("unfinished", dealCriteriaKey(criteria));
export function unfinishedRecord(criteria: CardSearchRequest, reason: string, refused: boolean, at: Date): SavedSearch {
    return {
        entry: { id: unfinishedId(criteria), kind: "find", at: at.toISOString(), name: criteria.name, imageUrl: null, detail: asked(criteria), result: { kind: "unfinished" } },
        search: { kind: "unfinished", criteria, reason, ...(refused && { refused }) },
        copies: [],
    };
}
/** One card looked up several times in a day, for several conditions, is one line showing the last. */
export function valueRecord(value: CardValue, at: Date): SavedSearch {
    const { printing, target, estimate, conditions, sold, pokescout, checkedAt, tcgplayer, mix } = value;
    // The same TCGplayer number the page shows: it has no slab prices, and "any" is weighted like the sales are.
    const market = target.kind === "graded" ? null : target.condition === "any" ? mixedPrice(tcgplayer, mix) : tcgplayer.find(row => row.condition === target.condition)?.price;
    return {
        entry: { id: stableId("value", printing.catalogId, printing.finish, printing.edition, day(at)), kind: "value", at: at.toISOString(), name: printing.name, imageUrl: catalogImage(printing.image),
            detail: line(printing.set, printing.number, EDITIONS[printing.edition ?? ""], FINISHES[printing.finish], targetLabel(target)),
            result: { kind: "value", pokescoutCents: cents(pokescout?.price), tcgplayerCents: cents(market), estimateCents: cents(estimate.price) } },
        search: { kind: "value", value: { printing, target, estimate, conditions, ...(sold && { sold }), ...(pokescout && { pokescout }), checkedAt, tcgplayer } },
        copies: [],
    };
}

/** The person's own goals, or the defaults when they sent none that make sense. */
export function flipSettings(input: unknown): FlipSettings {
    try {
        const { costs, targets } = input as FlipSettings;
        const settings = { costs: { ...FLIP_DEFAULTS.costs, ...costs, shipOutCents: { ...FLIP_DEFAULTS.costs.shipOutCents, ...costs?.shipOutCents } }, targets: { ...FLIP_DEFAULTS.targets, ...targets } };
        assertCosts(settings.costs); assertTargets(settings.targets);
        return settings;
    } catch { return FLIP_DEFAULTS; }
}
/** Dearer copies than these can't change which copy is best. */
const COPIES_PER_CARD = 5;
export function flipRecord(id: string, query: string, market: FlipMarket, sellers: ReadonlyMap<string, string>, settings: FlipSettings, at: Date): SavedSearch {
    const delivered = (listing: FlipListing) => listing.itemCents + (listing.shippingCents ?? settings.costs.unquotedShippingCents) + (listing.importCents ?? 0);
    const flips = bestCards(market.cards.map(card => cardFlips(card, settings))), best = flips[0];
    const copies = market.cards.flatMap(card => [...card.listings].sort((a, b) => delivered(a) - delivered(b)).slice(0, COPIES_PER_CARD)
        .flatMap(listing => { const seller = sellers.get(listing.itemId); return seller ? [{ seller, readAt: market.searchedAt ?? at.toISOString(), copy: { card: card.id, listing } }] : []; }));
    // The rest of a search that can still go on is about the live one.
    const { coverage: _coverage, next: _next, watch: _watch, ...kept } = market;
    const lead = best?.card ?? market.cards.find(card => catalogImage(card.imageUrl));
    return {
        entry: { id, kind: "flip", at: market.searchedAt ?? at.toISOString(), name: market.label, detail: market.cards.length === 1 ? line(market.cards[0]!.set, market.cards[0]!.number) : "", imageUrl: catalogImage(lead?.imageUrl),
            result: { kind: "flip", flips: flips.length, bestProfitCents: best?.best ? best.best.profitAtOfferCents ?? best.best.profitCents : null } },
        search: { kind: "flip", query, market: { ...kept, cards: market.cards.map(card => ({ ...card, imageUrl: catalogImage(card.imageUrl), listings: [] })) } },
        copies,
    };
}

/** Puts the copies that are left back into the result. */
export function restore(search: PastSearch, copies: readonly SavedCopy["copy"][]): PastSearch {
    if (search.kind === "find") return { ...search, copies: copies.filter((copy): copy is PastCopy => "totalCents" in copy &&
        (search.criteria.grader && search.criteria.grader !== "raw" || copy.assessedBack === true)) };
    if (search.kind !== "flip") return search;
    const byCard = new Map<string, FlipListing[]>();
    for (const copy of copies) if ("card" in copy) byCard.set(copy.card, [...byCard.get(copy.card) ?? [], copy.listing]);
    return { ...search, market: { ...search.market, cards: search.market.cards.map(card => ({ ...card, listings: byCard.get(card.id) ?? [] })) } };
}
