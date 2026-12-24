import type { ActiveMarket, CheckedCopy, ConditionCode, PokescoutReference, ShopCardCondition, ValueBand } from "../../shared/shop/contracts.ts";
import { compareToMarket, type ShopComparison } from "../../shared/shop/compare.ts";

// Typed fixtures for the in-store offer. Every card, price and listing is made up.

export const NOW = "2026-12-20T21:00:00.000Z";
export const minutesAgo = (minutes: number): string => new Date(Date.parse(NOW) - minutes * 60_000).toISOString();

export const raw = (condition: ConditionCode | "any"): ValueBand => ({ kind: "raw", condition });
export const slab = (grader: "PSA" | "CGC" | "BGS" | "SGC", grade: string): ValueBand => ({ kind: "graded", grader, grade });

export function copy(itemId: string, band: ValueBand, itemCents: number, shippingCents: number, extra: Partial<CheckedCopy> = {}): CheckedCopy {
    const importCents = extra.importCents ?? null;
    return {
        itemId, band, itemCents, shippingCents, importCents,
        deliveredCents: itemCents + shippingCents + (importCents ?? 0),
        title: `Fixture listing ${itemId}`, url: `https://www.ebay.com/itm/1000000000${itemId.length}`, photoUrl: null,
        seller: { name: `seller_${itemId}`, feedbackPct: 99.8, feedbackScore: 4210 },
        conditionSource: band.kind === "graded" ? "label" : "photo", acceptsOffers: false,
        checkedAt: minutesAgo(2), quotedAt: minutesAgo(2),
        ...extra,
    };
}

export function market(band: ValueBand, copies: CheckedCopy[], extra: Partial<ActiveMarket> = {}): ActiveMarket {
    return {
        status: "final", band, destinationZip: "10001",
        buyNow: copies[0] ?? null, lowestSoFarCents: null,
        typical: copies.length >= 3 ? { cents: copies[Math.floor((copies.length - 1) / 4)]!.deliveredCents, estimated: copies.length < 5, count: copies.length } : null,
        copies, otherBands: [], checkedAt: minutesAgo(2), cachedAt: null,
        usage: { ebayCalls: 6, aiUsd: 0.38, freshReviews: 9 },
        ...extra,
    };
}

export const ref = (band: ValueBand, cents: number, salesUsed = 14): PokescoutReference => ({ band, cents, estimated: salesUsed < 10, salesUsed });
export const photo = (band: ValueBand, range: [ConditionCode, ConditionCode] | null = null): ShopCardCondition => ({ band, range, source: "photo" });

const NM = raw("NM"), LP = raw("LP"), PSA8 = slab("PSA", "8");

/** Pokescout price $200 for NM (14 sales); cheapest checked NM copy $180 delivered. */
export const storeCopies = [
    copy("nm1", NM, 17250, 750),
    copy("nm2", NM, 18640, 0),
    copy("nm3", NM, 18699, 500),
    copy("nm4", NM, 19000, 425),
    copy("nm5", NM, 19900, 600),
];

export function compare(card: ShopCardCondition, reference: PokescoutReference | null, activeMarket: ActiveMarket | null): ShopComparison {
    return compareToMarket({ card, reference, market: activeMarket, now: NOW });
}

export const scenarios = {
    /** Straight from the Pokescout price, before any eBay check. */
    instant: () => compare(photo(NM), ref(NM, 20000), null),
    store: () => compare(photo(NM), ref(NM, 20000), market(NM, storeCopies)),
    typed: () => compare({ band: NM, range: null, source: "user" }, ref(NM, 20000), market(NM, storeCopies)),
    unsure: () => compare(photo(LP, ["NM", "LP"]), ref(LP, 15000, 11), market(LP, [copy("lp1", LP, 13200, 600), copy("lp2", LP, 14450, 0), copy("lp3", LP, 14500, 400)])),
    graded: () => compare({ band: PSA8, range: null, source: "label" }, ref(PSA8, 41000, 12), market(PSA8, [copy("g1", PSA8, 37900, 1000), copy("g2", PSA8, 40200, 0), copy("g3", PSA8, 41199, 800)])),
    thin: () => compare(photo(NM), ref(NM, 6400, 3), market(NM, [copy("t1", NM, 6600, 500), copy("t2", NM, 8850, 0)])),
    nocopy: () => compare(photo(NM), ref(NM, 20000), market(NM, [], { status: "none", otherBands: [{ band: LP, buyNowCents: 13800, count: 7 }] })),
    checking: () => compare(photo(NM), ref(NM, 20000), market(NM, [copy("c1", NM, 18640, 0), copy("c2", NM, 18699, 500)], { status: "checking", buyNow: null, typical: null, lowestSoFarCents: 18640 })),
    paused: () => compare(photo(NM), ref(NM, 20000), market(NM, storeCopies.map(c => ({ ...c, quotedAt: minutesAgo(200) })), { status: "paused", cachedAt: minutesAgo(200) })),
};
