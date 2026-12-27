import type { CardPrinting, CheckedSale, SoldSale } from "../../shared/market-value.ts";
import type { SaleRecord } from "./sale-records.ts";
import { namesNumber } from "./clean.ts";

// Which printing each sale is: our own call, because PKMNPrices labels a sale's printing only when its
// title named one. On a card that also has a 1st Edition that leaves most sales unlabeled (137 of 200
// Dark Charizard rows), and they are overwhelmingly Unlimited copies. Each sale ends with one answer:
//  - 1st Edition requires an explicit, uncontradicted title. Otherwise follow the title first;
//  - otherwise PKMNPrices' label, when it has one;
//  - otherwise what eBay's own record of the listing says, when we hold it (sale-records.ts);
//  - otherwise (unlabeled, title silent) Unlimited, since sellers name the premium printing. Its price
//    is no evidence: leaving out the dear ones would only make our own price look right.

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
/** Whether an edition the title names is this printing's. A Shadowless copy's title may also say "Unlimited". */
function matches(edition: Edition, printing: CardPrinting) {
    return edition === own(printing) || (printing.edition === "shadowless" && edition === "unlimited");
}
/** Each sale's printing call. `edition` gives a title read's edition, for wording the rules miss; `records` what eBay's record says. */
export function decidePrintings(sales: readonly SoldSale[], printing: CardPrinting, edition: (sale: SoldSale) => Edition | null = () => null,
    records: ReadonlyMap<number, SaleRecord> = new Map()): Map<number, PrintingCall> {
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
        const said = named(sale);
        // The title names an edition: that settles it, but a label of another finish is still another card.
        if (said) {
            const fits = matches(said, printing);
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
        if (recorded) { calls.set(sale.id, matches(recorded, printing) ? { ok: true, from: "record" } : { ok: false, reason: "wrong-card", mismatch: "another-edition" }); continue; }
        // Unlabeled with a silent title: Unlimited by default; never a 1st Edition or a Shadowless copy.
        calls.set(sale.id, own(printing) === "unlimited" ? { ok: true, from: "default" } : own(printing) === "first-edition" ? { ok: false, reason: "wrong-card", mismatch: "another-edition" } : { ok: false, reason: "unclear-printing" });
    }
    return calls;
}
/** "Holofoil" and "Unlimited Holofoil" name the same finish. */
function sameFinish(a: string, b: string) {
    const finish = (label: string) => label.toLowerCase().replace(/\b(?:1st|first)\s+edition\b|\bunlimited\b/g, "").replace(/[\s-]+/g, " ").trim();
    return finish(a) === finish(b);
}
