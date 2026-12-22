import type { CardPrinting } from "../../shared/market-value.ts";

type Finish = CardPrinting["finish"];
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const FINISH_VARIANTS: Record<Finish, RegExp> = {
    holo: /^(?:(?:1st|first) edition |unlimited )?holo(?:foil| foil)?$/,
    "reverse-holo": /^(?:(?:1st|first) edition |unlimited )?reverse holo(?:foil| foil)?$/,
    "non-holo": /^(?:(?:1st|first) edition |unlimited )?(?:normal|non holo|non holofoil|non foil)$/,
};

export type PriceVariant = { label: string; finish: Finish; first: boolean };

// Some PKMNPrices rows name only the edition. The English Jungle and Fossil
// checklists separate the holo and regular rares by collector number. Require
// both parts of the fraction plus matching rarity before using an unlabeled finish.
function numberedNonHolo(detail: Record<string, unknown>): boolean {
    if (!object(detail.set)) return false;
    const jungle = detail.set.name === "Jungle";
    if (!jungle && detail.set.name !== "Fossil") return false;
    const local = /^(\d+)(?:\/(\d+))?$/.exec(String(detail.number ?? ""));
    const full = /^(?:(\d+)\/)?(\d+)$/.exec(String(detail.total_set_number ?? ""));
    if (!local || !full) return false;
    const n = Number(local[1]), total = Number(full[2]);
    if (total !== (jungle ? 64 : 62) || local[2] && Number(local[2]) !== total || full[1] && Number(full[1]) !== n) return false;
    switch (detail.rarity) {
        case "Rare": return jungle ? n >= 17 && n <= 32 : n >= 16 && n <= 30;
        case "Uncommon": return jungle ? n >= 33 && n <= 48 : n >= 31 && n <= 45;
        case "Common": return jungle ? n >= 49 && n <= 64 : n >= 46 && n <= 57;
        default: return false;
    }
}

/** Preserve the provider’s exact label for the sales endpoint. */
export function priceVariants(detail: unknown): PriceVariant[] {
    if (!object(detail) || !Array.isArray(detail.prices)) return [];
    const plain = numberedNonHolo(detail) || (object(detail.set) && detail.set.name === "Base Set (Shadowless)" &&
        (detail.rarity === "Common" || detail.rarity === "Uncommon"));
    const variants = new Map<string, PriceVariant>();
    for (const row of detail.prices) {
        if (!object(row) || typeof row.variant !== "string") continue;
        const label = row.variant.trim();
        const normalized = label.toLowerCase().replace(/[-_]/g, " ").replace(/\s+/g, " ");
        const finish = plain && /^(1st edition|unlimited)$/.test(normalized) ? "non-holo" :
            (Object.keys(FINISH_VARIANTS) as Finish[]).find(key => FINISH_VARIANTS[key].test(normalized));
        if (finish) variants.set(label, { label, finish, first: /^(1st|first) edition\b/.test(normalized) });
    }
    return [...variants.values()];
}

export function variantFor(detail: unknown, finish: Finish, firstEdition = false): string | null {
    const labels = priceVariants(detail).filter(v => v.finish === finish);
    // Value can open a first-only catalog card by default. Find always has an explicit edition.
    if (!firstEdition && labels.length === 1) return labels[0]!.label;
    const matches = labels.filter(v => v.first === firstEdition);
    return matches.length === 1 ? matches[0]!.label : null;
}

export function finishesOf(detail: unknown): Finish[] {
    return (Object.keys(FINISH_VARIANTS) as Finish[]).filter(finish => variantFor(detail, finish));
}
