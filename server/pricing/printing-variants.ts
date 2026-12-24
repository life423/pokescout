import type { CardPrinting } from "../../shared/market-value.ts";

type Finish = CardPrinting["finish"];
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const FINISH_VARIANTS: Record<Finish, RegExp> = {
    holo: /^(?:(?:1st|first) edition |unlimited )?holo(?:foil| foil)?$/,
    "reverse-holo": /^(?:(?:1st|first) edition |unlimited )?reverse holo(?:foil| foil)?$/,
    "non-holo": /^(?:(?:1st|first) edition |unlimited )?(?:normal|non holo|non holofoil|non foil)$/,
};

export type PriceVariant = { label: string; finish: Finish; first: boolean };

// Some PKMNPrices rows name only the edition. The early sets' checklists separate the holo and regular rares by
// collector number. Require both parts of the fraction plus matching rarity before using an unlabeled finish.
// Each set's printed total and first and last regular rare; where given, its last uncommon and common too.
const REGULAR: Record<string, { total: number; rares: readonly [number, number]; uncommons?: number; commons?: number }> = {
    Jungle: { total: 64, rares: [17, 32], uncommons: 48, commons: 64 }, Fossil: { total: 62, rares: [16, 30], uncommons: 45, commons: 57 },
    // Trainers and Energy break the rarity order in these, so only the holo rares at the front are kept out.
    "Base Set (Shadowless)": { total: 102, rares: [17, 102] },
    "Team Rocket": { total: 82, rares: [18, 82] }, "Gym Heroes": { total: 132, rares: [20, 132] }, "Gym Challenge": { total: 132, rares: [21, 132] },
    "Neo Genesis": { total: 111, rares: [20, 111] }, "Neo Discovery": { total: 75, rares: [18, 75] },
    "Neo Revelation": { total: 64, rares: [15, 64] }, "Neo Destiny": { total: 105, rares: [17, 105] },
};
function numberedNonHolo(detail: Record<string, unknown>): boolean {
    const set = object(detail.set) && typeof detail.set.name === "string" && Object.hasOwn(REGULAR, detail.set.name) ? REGULAR[detail.set.name] : undefined;
    if (!set) return false;
    const local = /^(\d+)(?:\/(\d+))?$/.exec(String(detail.number ?? ""));
    const full = /^(?:(\d+)\/)?(\d+)$/.exec(String(detail.total_set_number ?? ""));
    if (!local || !full) return false;
    const n = Number(local[1]), total = Number(full[2]);
    if (total !== set.total || local[2] && Number(local[2]) !== total || full[1] && Number(full[1]) !== n) return false;
    const [first, last] = set.rares, within = (from: number, to: number) => n >= from && n <= to;
    switch (detail.rarity) {
        case "Rare": return within(first, last);
        case "Uncommon": return set.uncommons ? within(last + 1, set.uncommons) : within(first, last);
        case "Common": return set.uncommons && set.commons ? within(set.uncommons + 1, set.commons) : within(first, last);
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
