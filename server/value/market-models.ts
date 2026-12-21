import type { ConditionCode } from "../../shared/photo-grade.ts";

// Shadow comparison only. The coefficients below are explicit starting assumptions,
// not fitted to the audit cards. All three predictions are item-only USD.
export interface SaleHistory {
    condition: ConditionCode;
    asOf: string;
    current: number | null;
    samples: { age: number; price: number; weight: number; reliability: number }[];
}
export interface MarketAsk {
    id: string; seller: string; band: ConditionCode;
    price: number; shipping: number | null; total: number;
    quotedAt: string; eligible: boolean;
}
const cents = (v: number) => Math.round(v * 100);
const round = (v: number) => cents(v) / 100;
const median = (xs: number[]) => {
    const sorted = [...xs].sort((a,b) => a-b);
    return (sorted[Math.floor(xs.length/2)] + sorted[Math.floor((xs.length-1)/2)]) / 2;
};
const scale = (xs: number[]) => {
    const center = median(xs);
    return 1.4826 * median(xs.map(x => Math.abs(x - center)));
};
export function blendLogPrice(sold: number, ask: number, soldVariance: number, askVariance: number) {
    const weight = soldVariance / (soldVariance + askVariance);
    return { price: sold * Math.exp(weight * Math.log(ask / sold)), weight };
}

// All reads must be from one exact printing, destination and decision.
// eligible means the full fixed-price, seller, printing and photo checks passed.
export function substitutes(h: SaleHistory, asks: readonly MarketAsk[], subject: Pick<MarketAsk,"id"|"seller">) {
    const clock = Date.parse(h.asOf);
    const byId = new Map<string, MarketAsk | null>();
    for (const a of asks) {
        const old = byId.get(a.id.trim());
        if (!old) { if (old === undefined) byId.set(a.id.trim(), a); continue; }
        if (a.price !== old.price || a.shipping !== old.shipping || a.total !== old.total ||
            a.band !== old.band || a.seller !== old.seller || a.quotedAt !== old.quotedAt || a.eligible !== old.eligible)
            byId.set(a.id.trim(), null);
    }
    if (!subject.id.trim() || !subject.seller.trim()) return [];
    const sellers = new Set([subject.seller.trim().toLowerCase()]);
    const valid = [...byId.values()].filter((a): a is MarketAsk => {
        if (!a || !a.eligible || !a.id.trim() || a.id.trim() === subject.id.trim() || !a.seller.trim() ||
            a.band !== h.condition || a.shipping === null || !(a.shipping >= 0) || !(a.price > 0) ||
            !Number.isSafeInteger(cents(a.total)) || cents(a.price) + cents(a.shipping) !== cents(a.total)) return false;
        const age = clock - Date.parse(a.quotedAt);
        return age >= 0 && age <= 300000;
    }).sort((a,b) => cents(a.total)-cents(b.total) || (a.id < b.id ? -1 : 1));
    return valid.filter(a => {
        const seller = a.seller.trim().toLowerCase();
        if (sellers.has(seller)) return false;
        sellers.add(seller);
        return true;
    }).slice(0, 3);
}

// State = log item price and daily drift. p,c,q are the two diagonal
// variances and covariance. Damping limits extrapolation across long gaps.
function filterSales(rows: SaleHistory["samples"], noise: number) {
    const [first, ...rest] = rows;
    let x = Math.log(first.price), trend = 0, age = first.age;
    let p = noise / first.reliability, c = 0, q = .005 ** 2;
    function advance(days: number) {
        const decay = Math.exp(-days / 30), horizon = 30 * (1 - decay);
        x += horizon * trend;
        p += 2 * horizon * c + horizon ** 2 * q + days * .012 ** 2;
        c = decay * (c + horizon * q);
        q = decay ** 2 * q + (1 - decay ** 2) * .005 ** 2;
    }
    for (const row of rest) {
        advance(age - row.age);
        age = row.age;
        const variance = noise / row.reliability;
        const innovation = Math.log(row.price) - x, denom = p + variance;
        x += p / denom * innovation;
        trend += c / denom * innovation;
        q -= c * c / denom;
        p *= variance / denom;
        c *= variance / denom;
    }
    advance(age);
    return { price: Math.exp(x), variance: p };
}

/** Compare the existing Value median with two item-price forecasts. The
 * same active signal enters each challenger once, after all historical sales. */
export function compareMarket(h: SaleHistory, asks: readonly MarketAsk[], subject: Pick<MarketAsk,"id"|"seller">,
    askPremium = .05) {
    if (!Number.isFinite(askPremium) || askPremium <= -1) throw Error("Invalid asking premium");
    const offers = substitutes(h, asks, subject);
    const rows = h.samples, count = rows.length;
    const result = { current: h.current, sales: count, sellers: offers.length, replacement: offers[0]?.total ?? null };
    if (!count || h.current === null) return { ...result, dynamic: null, kalman: null, listingWeight: 0, kalmanWeight: 0 };
    const prices = rows.map(s => Math.log(s.price));
    const scatter = Math.max(.12, scale(prices), .25 / Math.sqrt(count));
    const state = filterSales(rows, scatter ** 2);
    if (!offers.length) return { ...result, dynamic: h.current, kalman: round(state.price), listingWeight: 0, kalmanWeight: 0 };
    const weights = rows.reduce((s,r) => s + r.weight, 0);
    const effective = weights ** 2 / rows.reduce((s,r) => s + r.weight ** 2, 0);
    const meanAge = rows.reduce((s,r) => s + r.age * r.weight, 0) / weights;
    const soldVariance = Math.PI / 2 * scatter ** 2 / effective + meanAge * .012 ** 2;
    // Rank substitutes by delivered total. Compare item amounts only because
    // historical shipping is missing. Spread and disagreement raise uncertainty.
    const logs = offers.map(a => Math.log(a.price));
    const mid = median(logs);
    const spread = logs.reduce((sum,v) => sum + (v-mid) ** 2, 0) / logs.length;
    const ask = Math.exp(mid) / (1 + askPremium);
    // One seller can split an arbitrary fraction of the price into postage.
    // Keep the delivered comparison, but distrust that item amount. A large
    // move away from sales also needs corroboration from independent sellers.
    const freight = median(offers.map(a => Math.log(a.total / a.price))) ** 2;
    const disagreement = Math.log(ask / h.current) ** 2;
    const askVariance = .10 ** 2 + freight + (.24 ** 2 + spread + disagreement) / logs.length;
    const dynamic = blendLogPrice(h.current, ask, soldVariance, askVariance);
    const kalman = blendLogPrice(state.price, ask, state.variance, askVariance);
    return { ...result, dynamic: round(dynamic.price), kalman: round(kalman.price),
        listingWeight: dynamic.weight, kalmanWeight: kalman.weight };
}
