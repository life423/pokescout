import { isTwoEditionSet, referenceEdition, type PhotoEdition } from "../catalog-photo.ts";
import type { PhotoPrinting } from "../catalog-photo-gap.ts";
import type { MoverRow } from "./types.ts";

/** JustTCG sometimes repeats the collector number in parentheses after the name. */
export function moverCardName(row: Pick<MoverRow, "name" | "number">): string {
    return row.number ? row.name.replace(/\s*\(\d+[a-z]?\)\s*$/i, "").trim() || row.name : row.name;
}

export function rowEdition(row: Pick<MoverRow, "set" | "printing">): PhotoEdition | null {
    if (!isTwoEditionSet(row.set)) return null;
    if (/\b(?:1st|first)[ -]+edition\b/i.test(row.printing)) return "first-edition";
    if (/\bshadowless\b/i.test(row.printing)) return "shadowless";
    return referenceEdition(row.set) ?? "unlimited";
}

export function moverPhotoPrinting(row: Pick<MoverRow, "tcgplayerId" | "name" | "set" | "number" | "printing">): PhotoPrinting {
    const label = row.printing.replace(/^(?:(?:1st|first)[ -]+edition|unlimited|shadowless)\s*/i, "").trim();
    // An edition with nothing after it, such as "Unlimited", is the card without foil: foil ones say "Unlimited Holofoil".
    const finish = !label && row.printing.trim() ? "non-holo" : /^reverse[ -]holo(?:foil)?$/i.test(label) ? "reverse-holo"
        : /^(?:non[ -]?holo(?:foil)?|normal)$/i.test(label) ? "non-holo"
        : /^holo(?:foil)?$/i.test(label) ? "holo" : null;
    return { tcgplayerId: row.tcgplayerId, name: moverCardName(row), set: row.set, number: row.number,
        edition: rowEdition(row) ?? "unlimited", finish };
}
