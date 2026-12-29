import type { CardPrinting, CheckedSale, ConditionClass, SoldSale } from "../../shared/market-value.ts";
import { CONDITION_STEP } from "../../shared/pokescout-price.ts";
import type { SaleRecord } from "./sale-records.ts";
import { namesNumber } from "./clean.ts";

// Which printing each sale is: our own call, because PKMNPrices labels a sale's printing only when its
// title named one. On a card that also has a 1st Edition that leaves most sales unlabeled (137 of 200
// Dark Charizard rows), and they are overwhelmingly Unlimited copies. Each sale ends with one answer:
//  - 1st Edition requires an explicit, uncontradicted title. Otherwise follow the title first;
//  - otherwise PKMNPrices' label, when it has one;
//  - otherwise what the sale's own page settles, its picture first, when we hold that (sale-records.ts);
//  - otherwise (unlabeled, title silent) Unlimited, since sellers name the premium printing.
// A price never decides an edition. It only says which silent sales are in doubt: one that costs nearly as much as a 1st Edition
// waits until its record names an edition, and then counts or not on what that says. A record that names none leaves it waiting:
// pictures of such sales showed a 1st Edition stamp on 23 of 138. Prices are compared as if every copy were Near Mint: otherwise a
// clean Unlimited copy looks as dear as a worn 1st Edition.

export type Edition = "first-edition" | "shadowless" | "unlimited";
export type PrintingCall = { ok: true; from: "title" | "label" | "record" | "default" } | { ok: false; reason: "wrong-card" | "unclear-printing"; mismatch?: CheckedSale["mismatch"] };

export function titleEdition(title: string): Edition | null {
    if (/\b(?:1st|first)[\s-]*ed(?:ition|\.)?\b/i.test(title)) return "first-edition";
    if (/\bshadowless\b|\bno[\s-]shadow\b/i.test(title)) return "shadowless";
    if (/\bunlimited\b/i.test(title)) return "unlimited";
    return null;
}
/** The edition a PKMNPrices label names on this record: Shadowless records label their Unlimited copies "Unlimited". */
function labelEdition(variant: string, printing: CardPrinting): Edition {
    if (/\b(?:1st|first)\b/i.test(variant)) return "first-edition";
    return printing.edition === "shadowless" ? "shadowless" : "unlimited";
}
const own = (printing: CardPrinting): Edition => printing.edition ?? "unlimited";
const words = (text: string) => new Set(text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").split(" ").filter(Boolean));
/** Whether a title names the card: every word of its name ("Dark Charizard", "Umbreon VMAX"). */
export function namesCard(title: string, name: string) {
    const have = words(title);
    return [...words(name)].every(word => have.has(word));
}
/** "Exact" sales PKMNPrices pinned to this card; "shared" ones (collected for more than one card) and "unknown" ones only when the
 * title names this card's name or number. A title naming another Pokemon under an edition word is still another card. */
export function isThisCard(sale: SoldSale, printing: CardPrinting) {
    if (namesCard(sale.title, printing.name) || namesNumber(sale.title, printing.number)) return true;
    return sale.attribution === "exact";
}
const NEGATED_SHADOWLESS = /\b(?:not|non|no)[\s-]+(?:a[\s-]+)?shadowless\b/i;
const premium = (printing: CardPrinting) => own(printing) === "unlimited";
const logMedian = (prices: number[]) => {
    const sorted = prices.map(Math.log).sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/** What a copy of unknown condition counts as: about Lightly to Moderately Played, as most are. */
const UNKNOWN_STEP = 0.6;
/** Heavily Played and Damaged copies count as Moderately Played here. Their prices vary too much to scale up further: a dear
 * Damaged Unlimited copy would look like a 1st Edition. */
const LEAST_STEP = CONDITION_STEP.MP;

/** Each sale's printing call. `edition` gives a title read's edition, for wording the rules miss; `records` what eBay's record says;
 * `condition` a raw sale's condition. */
export function decidePrintings(sales: readonly SoldSale[], printing: CardPrinting, edition: (sale: SoldSale) => Edition | null = () => null,
    records: ReadonlyMap<number, SaleRecord> = new Map(),
    condition: (sale: SoldSale) => ConditionClass | null = () => null): Map<number, PrintingCall> {
    const calls = new Map<number, PrintingCall>();
    const named = (sale: SoldSale) => titleEdition(sale.title) ?? edition(sale);
    for (const sale of sales) {
        // First, is it this card at all: PKMNPrices pinned it to this card, or the title names its name or number.
        if (!isThisCard(sale, printing)) { calls.set(sale.id, { ok: false, reason: "wrong-card", mismatch: "not-named" }); continue; }
        // A premium quote requires explicit title evidence, even on a provider-labeled row.
        if (own(printing) === "first-edition" && (titleEdition(sale.title) !== "first-edition"
            || /\b(?:unlimited|shadowless|no[\s-]shadow|(?:not|non)[\s-]*(?:1st|first))\b/i.test(sale.title))) {
            calls.set(sale.id, { ok: false, reason: "wrong-card", mismatch: "another-edition" });
            continue;
        }
        // Only the catalog label aliases Unlimited to Shadowless. A seller can explicitly rule it out.
        if (own(printing) === "shadowless" && NEGATED_SHADOWLESS.test(sale.title)) {
            calls.set(sale.id, { ok: false, reason: "wrong-card", mismatch: "another-edition" });
            continue;
        }
        const said = named(sale);
        // The title names an edition: that settles it, but a label of another finish is still another card.
        if (said) {
            const fits = said === own(printing);
            calls.set(sale.id, fits && (!sale.variant || sameFinish(sale.variant, printing.variant)) ? { ok: true, from: "title" } : { ok: false, reason: "wrong-card", mismatch: fits ? "finish" : "another-edition" });
            continue;
        }
        if (sale.variant) {
            // Another edition's label, or another finish's (an unfiltered read brings the reverse holos too).
            const fits = labelEdition(sale.variant, printing) === own(printing);
            if (!fits || !sameFinish(sale.variant, printing.variant)) { calls.set(sale.id, { ok: false, reason: "wrong-card", mismatch: fits ? "finish" : "another-edition" }); continue; }
            calls.set(sale.id, { ok: true, from: "label" });
            continue;
        }
        // A 1st Edition quote was settled above: it takes the seller's own words, not a ticked box.
        const recorded = records.get(sale.id)?.edition;
        // "No stamp" doesn't say whether a copy is Shadowless, so on that printing it only rules out a 1st Edition.
        if (recorded === "unlimited" && own(printing) === "shadowless") { calls.set(sale.id, { ok: false, reason: "unclear-printing", mismatch: "edition-unconfirmed" }); continue; }
        if (recorded) { calls.set(sale.id, recorded === own(printing) ? { ok: true, from: "record" } : { ok: false, reason: "wrong-card", mismatch: "another-edition" }); continue; }
        // Unlabeled with a silent title: Unlimited by default; never a 1st Edition or a Shadowless copy.
        calls.set(sale.id, own(printing) === "unlimited" ? { ok: true, from: "default" } : own(printing) === "first-edition" ? { ok: false, reason: "wrong-card", mismatch: "another-edition" } : { ok: false, reason: "unclear-printing" });
    }
    // Which silent sales wait for a record: judged by the premium printing's sales and this printing's confirmed ones, three of each at least.
    if (premium(printing)) {
        const clean = (sale: SoldSale) => { const code = condition(sale); return code === null ? sale.price : sale.price / (code === "unknown" ? UNKNOWN_STEP : Math.max(CONDITION_STEP[code], LEAST_STEP)); };
        const confirmed = sales.filter(sale => { const call = calls.get(sale.id); return call?.ok && call.from !== "default"; }).map(clean);
        const other = sales.filter(sale => { const said = named(sale) ?? (sale.variant ? labelEdition(sale.variant, printing) : null); return said === "first-edition" || said === "shadowless"; }).map(clean);
        if (confirmed.length >= 3 && other.length >= 3) {
            const mine = logMedian(confirmed), theirs = logMedian(other);
            if (theirs > mine) {
                const midpoint = (mine + theirs) / 2;
                for (const sale of sales) {
                    const call = calls.get(sale.id);
                    if (call?.ok && call.from === "default" && Math.log(clean(sale)) > midpoint) calls.set(sale.id, { ok: false, reason: "unclear-printing", mismatch: "edition-unconfirmed" });
                }
            }
        }
    }
    return calls;
}
/** "Holofoil" and "Unlimited Holofoil" name the same finish. */
function sameFinish(a: string, b: string) {
    const finish = (label: string) => label.toLowerCase().replace(/\b(?:1st|first)\s+edition\b|\bunlimited\b/g, "").replace(/[\s-]+/g, " ").trim();
    return finish(a) === finish(b);
}
