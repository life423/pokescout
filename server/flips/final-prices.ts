import { randomUUID } from "node:crypto";
import type { CardFlips } from "../../shared/calculators/market.ts";
import type { CardPrinting } from "../../shared/market-value.ts";
import { printing } from "../db/observations.ts";
import { saveFlowQuotes, type QuoteWriter } from "../value/flow-quote.ts";
import type { FlipKind } from "./match.ts";
import { resaleEvidence, type ResaleKey, type ResalePrices } from "./price.ts";

export interface ReturnedPrice { card: CardPrinting; key: ResaleKey; prices: ResalePrices }
const LIMIT = 32;

/** More carries earlier cards forward. Count each returned printing and band
 * once, across all rounds. A single updatable count marks a truncated batch. */
export function flipQuoteRecorder(target: FlipKind, write?: QuoteWriter) {
    const seen = new Set<string>(), batch = randomUUID();
    return (returned: ReturnedPrice[], calculations: readonly CardFlips[]) => saveFlowQuotes("flip", () => {
        const rows: Record<string, unknown>[] = [];
        const byPrice = new Map(calculations.map(entry => [entry.card.resale, entry]));
        const before = seen.size;
        for (const { card, key, prices } of returned) {
            const identity = JSON.stringify([card.catalogId, card.finish, card.edition, card.variant, key]);
            if (seen.has(identity)) continue;
            seen.add(identity);
            if (seen.size > LIMIT) continue;
            const resale = prices[key];
            const condition = key === "slab" ? null : key;
            const facts = resaleEvidence.get(prices)?.get(key) ?? {
                printing: printing(card), variant: card.variant, target: target.kind === "raw" ? { kind: "raw", condition }
                    : { kind: "graded", grader: target.grader, grade: target.grade, qualifier: target.qualifier },
                basis: "sales-weighted-median", evidenceComplete: false, used: [],
            };
            const calculation = resale && byPrice.get(resale), best = calculation?.best;
            const cautious = calculation?.flips[0]?.cautiousSale.saleCents;
            rows.push({ ...facts, slot: seen.size, role: "worth", price: resale ? resale.cents / 100 : null,
                reason: resale ? undefined : "no-qualifying-resale", paceSales: resale?.sales, paceDays: resale?.windowDays,
                cautiousPrice: cautious === undefined ? null : cautious / 100,
                cost: best ? { askingItem: best.copy.itemCents / 100, purchaseTotal: best.purchase.totalCents / 100,
                    openingOffer: best.offer ? best.offer.openCents / 100 : null } : null });
        }
        if (seen.size > LIMIT && seen.size !== before) rows.push({
            kind: "flow-quote-coverage", slot: "coverage", eligible: seen.size, selected: LIMIT, omitted: seen.size - LIMIT,
        });
        return rows;
    }, write, batch);
}
