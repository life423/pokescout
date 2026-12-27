import type { CardSearchResponse } from "../../shared/card-search.ts";
import { pickedPrinting, salesLikePick } from "../../shared/pick-price.ts";
import { rankOffers, type SearchRunEvent, type WorkflowOutcome } from "../../shared/search-pipeline.ts";
import { printing } from "../db/observations.ts";
import { saleFacts, saveFlowQuotes, type QuoteWriter } from "../value/flow-quote.ts";
import { aboutSamePrice } from "./graded/rank.ts";
import { comparisonPrintings } from "./deal-evaluation.ts";
import { usualEvidence } from "./recent-sales.ts";

/** Repeat the page's evidence checks, never its search. A delivered offer is
 * a cost, and the median beside the pick isn't a raw valuation. */
export function recordFindPrices(data: CardSearchResponse, outcome: WorkflowOutcome,
    events: readonly SearchRunEvent[], write?: QuoteWriter) {
    saveFlowQuotes("find", () => {
        const { criteria, reviews, evaluation } = outcome;
        const { recommendations } = rankOffers(data, reviews, criteria, true, evaluation);
        const comparisons = evaluation?.marketComparisons ?? [];
        const bindings = comparisonPrintings.get(comparisons);
        const details = (index: number) => {
            const pick = recommendations[index], review = pick && reviews[pick.listing.id]?.result;
            const exact = pickedPrinting(review);
            const target = criteria.grader && criteria.grader !== "raw"
                ? { kind: "graded", grader: criteria.grader, grade: criteria.grade, qualifier: null }
                : { kind: "raw", condition: exact?.condition ?? null };
            const edition = !criteria.edition || criteria.edition === "any" ? exact?.edition : criteria.edition;
            const finish = !criteria.finish || criteria.finish === "any" ? exact?.finish : criteria.finish;
            const catalog = bindings?.get(`${edition}:${finish}`);
            const card = catalog?.card ?? review?.identifiedCard;
            return { target, printing: card ? printing({ ...card, edition: edition ?? card.edition, finish }) : null,
                variant: catalog?.variant,
                checkedAt: review?.refreshedTerms?.checkedAt ?? evaluation?.checkedAt ?? data.checkedAt };
        };
        const rows: Record<string, unknown>[] = recommendations.map(({ listing }, index) => ({
            ...details(index), role: "cost", rank: index + 1, unit: "delivered", price: listing.total,
            basis: "item-plus-shipping", used: [], salesUsed: 0,
        }));
        const lead = recommendations[0], pick = lead && pickedPrinting(reviews[lead.listing.id]?.result);
        const ranked = comparisons.find(row => row.applicability === "certified-grade");
        const shown = salesLikePick(comparisons, pick ?? null);
        // A case-quality tie can use a certified comparison even if the final
        // printing differs. Label it separately from a displayed comparison.
        const contexts = lead && ranked && !shown.includes(ranked) ? [...shown, ranked] : shown;
        for (const comparison of contexts) {
            const { identity, grader, grade, checkedAt, sales, median, periodDays } = comparison;
            const catalog = bindings?.get(`${identity.edition}:${identity.finish}`);
            rows.push({ role: "comparison", printing: catalog ? printing({ ...catalog.card, edition: identity.edition,
                finish: identity.finish }) : null, variant: catalog?.variant, checkedAt,
                target: grader === "raw" ? { kind: "raw", condition: pick?.condition } : { kind: "graded", grader, grade, qualifier: null },
                price: median, basis: "median", windowDays: periodDays, displayed: shown.includes(comparison),
                tieAllowanceCents: comparison === ranked ? aboutSamePrice(sales, median) : undefined,
                ...saleFacts(sales.map(({ id, price, soldAt, saleType }) => ({ id, price, soldOn: soldAt.slice(0, 10),
                    saleType, conditionFrom: grader === "raw" ? "title" : null })), checkedAt.slice(0, 10)) });
        }
        const usual = events.findLast(event => event.type === "sales")?.sales;
        if (usual) rows.push({ role: "worth", source: "graded-preview", ...usualEvidence.get(usual), price: usual.usual });
        else rows.push({ ...details(0), role: "worth", price: null, basis: null, salesUsed: 0, used: [],
            reason: !lead ? "no-final-pick" : !criteria.grader || criteria.grader === "raw" ? "no-raw-valuation" : "no-usual-price" });
        // A pick whose own page didn't settle its printing still says what was searched for.
        const { name, number, set, edition, finish } = criteria;
        const searched = { name, number, set, edition, finish };
        return rows.map(row => ({ ...row, searched }));
    }, write);
}
