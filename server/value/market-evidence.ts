import type { MarketComparison } from "../../shared/deals.ts";
import type { SoldSale } from "../../shared/market-value.ts";
import type { RawOffer } from "../search/raw-rank.ts";
import { digest, type Observation } from "../db/observations.ts";
import { replayMode } from "../lib/dev-replay.ts";
import { parseSale } from "./market-data.ts";
import { checkSales, namesNumber } from "./clean.ts";
import { namesCard, titleEdition } from "./printing.ts";
import { freezeForecast, type Printing, type ReportStudyMiss } from "./market-calibration.ts";
import { prepareSales } from "./market-input.ts";
import type { MarketAsk } from "./market-models.ts";

// The catalog binding comes from the accepted provider lookup. Keep it out
// of client payloads and avoid guessing a catalog ID from a search string.
type Source = { printing: Printing; page: unknown[] };
const pages = new WeakMap<readonly MarketComparison[], Source[]>();
export function rememberPaidPage(results: readonly MarketComparison[], printing: Printing, value: unknown,
    asOf?: string, saveSales?: (rows: Observation[]) => void) {
    if (!value || typeof value !== "object" || !("data" in value) ||
        !Array.isArray(value.data) || value.data.length > 8) return;
    const group = pages.get(results) ?? [];
    group.push({ printing, page: value.data });
    pages.set(results, group);
    // A normal Find can supply a later outcome even when it has no new forecast.
    // Project the paid page only. Keep neither the listing nor the searcher's data.
    if (!saveSales || !asOf) return;
    const page = value.data;
    setImmediate(() => {
        try {
            if (replayMode() !== "off") return;
            const day = asOf.slice(0, 10);
            const parsed = page.map(parseSale).filter((s): s is SoldSale => !!s && s.id > 0 && !!s.itemId &&
                s.soldOn <= day && Date.parse(day) - Date.parse(s.soldOn) <= 90 * 86400000);
            const rows: Observation[] = [];
            for (const s of verifiedSales(printing, parsed)) {
                const id = String(s.id);
                const sale = { id, printing, condition: s.condition, day: s.soldOn, price: s.price, saleType: s.saleType };
                rows.push({ table: "value_snapshots", key: digest("find-paid-sale:" + id),
                    data: { kind: "find-paid-sale", sale } });
            }
            if (rows.length) void Promise.resolve(saveSales(rows)).catch(() => {});
        } catch { /* Optional evidence must never delay or fail Find. */ }
    });
}
type Identity = MarketComparison["identity"];
export type VerifiedPeer = RawOffer & MarketAsk & { identity: Identity; destination: string; twoViews?: boolean; sellerWarning?: boolean };
const matches = (a: Identity, b: Identity) => a.name === b.name && a.number === b.number &&
    a.set === b.set && a.finish === b.finish && a.edition === b.edition;

export function verifiedSales(printing: Printing, rows: SoldSale[]) {
    const eligible = rows.filter(s => s.attribution === "exact" && s.currency === "USD" &&
        !s.grade && !s.grader && !s.qualifier && namesCard(s.title, printing.name) && namesNumber(s.title, printing.number) &&
        !/\b(?:graded|slab|PSA|CGC|BGS|SGC|TAG)\b/i.test(s.title) && Number.isFinite(s.price) && s.price > 0 &&
        s.variant?.toLowerCase() === printing.variant.toLowerCase() &&
        ["auction","fixed_price","best_offer_accepted"].includes(s.saleType ?? "") &&
        /^\d{4}-\d\d-\d\d$/.test(s.soldOn) && Number.isFinite(Date.parse(s.soldOn)) &&
        (titleEdition(s.title) === printing.edition || (!titleEdition(s.title) && printing.edition === "unlimited")));
    // checkSales ordinarily keeps the newest row per item. For calibration a
    // conflicting duplicate must not let provider row order pick the outcome.
    const evidence = new Map<string, string | null>();
    for (const s of eligible) {
        const key = s.itemId || "sale-" + s.id;
        const signature = JSON.stringify([s.price, s.soldOn, s.title, s.saleType, s.sellerCountry]);
        if (!evidence.has(key)) evidence.set(key, signature);
        else if (evidence.get(key) !== signature) evidence.set(key, null);
    }
    const consistent = eligible.filter(s => evidence.get(s.itemId || "sale-" + s.id) !== null);
    return checkSales(consistent, { ...printing, cardId: Number(printing.catalogId.slice(11)), image: null },
        { kind:"raw", condition:"any" }).filter(s => s.counted && s.condition && s.condition !== "unknown");
}

export function finalistForecast(asOf: string, comparisons: readonly MarketComparison[],
    subject: VerifiedPeer, finalists: readonly VerifiedPeer[], miss?: ReportStudyMiss) {
    // A heavy-wear disclosure can coexist with an optimistic photo estimate.
    // Keep the photo verdict but don't price a better band from that disagreement.
    const valid = (o: VerifiedPeer) => o.eligible && (!o.sellerWarning || o.band === "HP" || o.band === "DMG") &&
        (!o.limitedViews || o.twoViews === true) && o.surface != null && o.corners != null &&
        o.edges != null && o.destination === subject.destination && matches(o.identity,subject.identity) &&
        o.psa < 9 && Date.parse(asOf) >= Date.parse(o.quotedAt) && Date.parse(asOf) - Date.parse(o.quotedAt) <= 300000;
    // Sold NM pools 7–10. Do not extrapolate a Mint-specific premium.
    if (!subject.destination || !valid(subject)) return miss?.("no-reliable-subject");
    const sources = pages.get(comparisons)?.filter(s => matches(s.printing,subject.identity));
    if (!sources?.length) return miss?.("no-exact-paid-page");
    if (sources.length !== 1) return miss?.("ambiguous-paid-page");
    const { printing, page } = sources[0];
    const exclude = new Set([subject,...finalists].map(o => o.id.split("|")[1] ?? o.id));
    const sales: SoldSale[] = [];
    for (const row of page) {
        const s = parseSale(row);
        if (!s?.itemId || exclude.has(s.itemId) || s.soldOn >= asOf.slice(0,10) ||
            Date.parse(asOf.slice(0,10)) - Date.parse(s.soldOn) > 90 * 86400000) continue;
        sales.push(s);
    }
    const h = prepareSales(verifiedSales(printing,sales),subject.band,asOf);
    const peers = finalists.filter(valid);
    // Keep the primary study unchanged when a strict comparison is possible.
    if (!subject.limitedViews) {
        const strict = freezeForecast(printing, h, peers.filter(o => !o.limitedViews), subject);
        if (strict) return strict;
    }
    // Report a miss only when both the strict and two-view cohorts fail.
    return freezeForecast(printing, h, peers, subject, "two-view", miss);
}
