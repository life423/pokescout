import { normalizeCardNumber } from "../../shared/card-number.ts";
import type { CardPrinting } from "../../shared/market-value.ts";
import type { DealEvaluation } from "../../shared/deals.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import { compareMarket, substitutes, type MarketAsk, type SaleHistory } from "./market-models.ts";

// Only the private, post-run audit requests projections. No quotes on the public
// evaluation object, extra provider calls, or waits for another database write.
type StudyMiss = "no-reliable-subject" | "no-exact-paid-page" | "ambiguous-paid-page" |
    "no-matching-condition-sales" | "no-verified-competing-seller" | "invalid-forecast" |
    "projection-error" | "untracked-winner";
export type ReportStudyMiss = (reason: StudyMiss) => undefined;
type Projection = (miss: ReportStudyMiss) => Forecast | undefined;
type StudyFields = { marketStudy?: Forecast; marketStudyMiss?: StudyMiss };
const studies = new WeakMap<DealEvaluation, Projection | StudyFields>();
export function trackMarket(result: DealEvaluation, project: Projection) {
    studies.set(result, project);
}
export function marketAuditFields(result: DealEvaluation): StudyFields {
    const project = studies.get(result);
    if (!project) return { marketStudyMiss: "untracked-winner" };
    if (typeof project !== "function") return project;
    // Retain only the forecast or the first failed evidence gate. Release
    // the closure over finalists, even on failure. Never log exception text.
    studies.delete(result);
    let fields: StudyFields;
    try {
        let reason: StudyMiss = "invalid-forecast";
        const forecast = project(code => { reason = code; return undefined; });
        fields = forecast ? { marketStudy: forecast } : { marketStudyMiss: reason };
    } catch { fields = { marketStudyMiss: "projection-error" }; }
    studies.set(result, fields);
    return fields;
}
export function studyForAudit(result?: DealEvaluation | null) {
    return result ? marketAuditFields(result).marketStudy : undefined;
}

export type Printing = Omit<CardPrinting, "image" | "cardId"> & {edition: NonNullable<CardPrinting["edition"]>};
const key = (p: Printing, condition: ConditionCode) =>
    JSON.stringify([p.catalogId, p.set, normalizeCardNumber(p.number), p.name, p.finish, p.edition, p.variant, condition]);
const dayMs = 86400000;
function median(values: number[]) {
    const a = [...values].sort((x,y) => x-y);
    return (a[Math.floor(a.length/2)] + a[Math.floor((a.length-1)/2)]) / 2;
}

// Persist our own forecasts and coarse five-log-point bins. No row, exact
// replacement price, seller, listing ID, title, image or destination leaves here.
export function freezeForecast(p: Printing, h: SaleHistory, asks: readonly MarketAsk[],
    subject: Pick<MarketAsk, "id" | "seller">, coverage: "strict" | "two-view" = "strict", miss?: ReportStudyMiss) {
    const group = substitutes(h, asks, subject);
    if (!p.edition || !p.variant || !/^pkmnprices-\d+$/.test(p.catalogId)) return miss?.("invalid-forecast");
    if (!h.current || h.current <= 0 || !h.samples.length) return miss?.("no-matching-condition-sales");
    if (!group.length) return miss?.("no-verified-competing-seller");
    const main = compareMarket(h, group, subject);
    const floor = compareMarket(h, [group[0]], subject);
    const zero = compareMarket(h, group, subject, 0);
    if (![main.dynamic, main.kalman, floor.dynamic, zero.dynamic, h.current]
        .every(n => n && n > 0 && Number.isFinite(n))) return miss?.("invalid-forecast");
    const { catalogId, name, set, number, variant, edition, finish } = p;
    const gaps = group.map(row => Math.log(row.price / h.current!));
    const bin = (logGap: number) => Math.round(logGap * 20);
    return {
        version: 1 as const, coverage, asOf: new Date(h.asOf).toISOString(), condition: h.condition,
        printing: { catalogId, name, set, number, variant, edition, finish },
        sales: main.sales, sellers: main.sellers, weightPct: Math.round(main.listingWeight * 100),
        mid: bin(median(gaps)), floor: bin(gaps[0]),
        current: h.current, dynamic: main.dynamic!, kalman: main.kalman!,
        floorDynamic: floor.dynamic!, noDiscount: zero.dynamic!
    };
}
export type Forecast = NonNullable<ReturnType<typeof freezeForecast>>;
export interface Observation {
    printing: Printing; day: string; condition: ConditionCode; price: number; id: string;
}
type Pair = { f: Forecast; actual: number };
function relationship(pairs: Pair[], signal: "floor" | "mid") {
    // Descriptive only. Expose no coefficient until multiple printings and
    // enough distinct signal values exist. Do not use this fit to rate itself.
    if (pairs.length < 20 || new Set(pairs.map(p => p.f.printing.catalogId)).size < 10) return null;
    const x = pairs.map(p => p.f[signal] / 20);
    const y = pairs.map(p => Math.log(p.actual / p.f.current));
    const sum = (a: number[]) => a.reduce((s, v) => s+v, 0);
    const mx = sum(x)/x.length, my = sum(y)/y.length;
    const xx = sum(x.map(v => (v-mx)**2));
    if (new Set(x).size < 3 || xx < 1e-8) return null;
    const slope = sum(x.map((v,i) => (v-mx)*(y[i]-my))) / xx;
    return { slope, intercept: my - slope*mx };
}

// The first later observed sale day, regardless of whether the price agrees
// with the forecast. A day with several comparable sales gets a single vote.
export function scoreForecasts(forecasts: readonly Forecast[], sales: readonly Observation[], today: string) {
    const unique = new Map<string, Observation | null>();
    for (const s of sales) {
        if (!s.id || !(s.price > 0) || !Number.isFinite(s.price) || s.day >= today ||
            !/^\d{4}-\d\d-\d\d$/.test(s.day) || !Number.isFinite(Date.parse(s.day))) continue;
        const id = key(s.printing, s.condition) + ":" + s.id;
        const prior = unique.get(id);
        if (prior === undefined) unique.set(id, s);
        else if (prior && (prior.day !== s.day || prior.price !== s.price)) unique.set(id, null);
    }
    const byCard = new Map<string, Map<string, number[]>>();
    for (const s of unique.values()) if (s) {
        const k = key(s.printing, s.condition);
        const days = byCard.get(k) ?? new Map<string, number[]>();
        const prices = days.get(s.day) ?? [];
        prices.push(s.price);
        days.set(s.day, prices);
        byCard.set(k, days);
    }
    let expired = 0, pending = 0, repeated = 0;
    const seen = new Set<string>(), pairs: Pair[] = [];
    for (const f of [...forecasts].sort((a,b) => a.asOf.localeCompare(b.asOf) ||
        JSON.stringify(a).localeCompare(JSON.stringify(b)))) {
        const k = key(f.printing, f.condition), days = byCard.get(k);
        const before = f.asOf.slice(0,10), end = Date.parse(before) + 30*dayMs;
        const day = days && [...days.keys()].filter(d => d > before && Date.parse(d) <= end).sort()[0];
        if (!days || !day) {
            if (end < Date.parse(today)) expired++;
            else pending++;
            continue;
        }
        if (seen.has(k+day)) { repeated++; continue; }
        seen.add(k+day);
        pairs.push({ f, actual: median(days.get(day)!) });
    }
    const methods = ["current", "dynamic", "kalman", "floorDynamic", "noDiscount"] as const;
    const metrics = Object.fromEntries(methods.map(method => {
        const usd = pairs.map(({ f, actual }) => Math.abs(f[method] - actual));
        const pct = pairs.map(({ actual }, i) => 100 * usd[i] / actual);
        const gains = pairs.map(({ f, actual },i) => Math.round(10000*(Math.abs(f.current-actual)-usd[i])));
        return [method, { medianPct: pct.length ? median(pct) : null, medianUsd: usd.length ? median(usd) : null,
            better: gains.filter(g => g > 0).length, worse: gains.filter(g => g < 0).length }];
    }));
    return { forecasts: forecasts.length, matched: pairs.length, repeated, expired, pending,
        printings: new Set(pairs.map(p => p.f.printing.catalogId)).size, metrics,
        relationship: { mid: relationship(pairs,"mid"), floor: relationship(pairs,"floor") } };
}
