import type { RequestHandler } from "express";
import { photoGapBatchSize, type PhotoGap } from "../../../shared/catalog-photo-gap.ts";
import { setKey } from "../../../shared/sets.ts";
import { plainText } from "../../../shared/text.ts";
import { digest, observe, type Observation } from "../../db/observations.ts";

const field = (v: unknown, max: number): v is string =>
    typeof v === "string" && v.trim().length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);

/** One row per version of a card, however many screens or catalogs miss its picture; the database counts the times.
 * A display report can suggest a printing for offline review. It grants no access to source images. */
export function gapObservation(input: unknown): Observation | null {
    if (!input || typeof input !== "object") return null;
    const { printing: p, where, reason, shown } = input as Partial<PhotoGap>;
    if (!p || typeof p !== "object" || !["find", "search-choices", "check-value", "movers"].includes(where ?? "") ||
        !["no-source", "load-failed"].includes(reason ?? "") ||
        shown !== undefined && !["close-up", "drawn-shine", "outline"].includes(shown) || !field(p.name, 120) || !field(p.set, 120)) return null;
    const { catalogId, tcgplayerId, number, edition, finish } = p;
    if (!catalogId && !tcgplayerId ||
        catalogId !== undefined && (!field(catalogId, 48) || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(catalogId)) ||
        tcgplayerId !== undefined && (!field(tcgplayerId, 16) || !/^\d+$/.test(tcgplayerId)) ||
        number !== null && (!field(number, 32) || !/^[A-Za-z0-9# /-]+$/.test(number)) ||
        edition !== null && !["unlimited", "first-edition", "shadowless"].includes(edition) ||
        finish !== null && !["holo", "reverse-holo", "non-holo"].includes(finish)) return null;
    const printing = { catalogId, tcgplayerId, name: p.name.trim(), set: p.set.trim(), number, edition, finish };
    const key = digest(JSON.stringify(["missing-front", plainText(printing.name), setKey(printing.set).replace(/^base$/, "base set"),
        number?.toUpperCase().replace(/[#\s]/g, "").replace(/(^|\/)0+(?=\d)/g, "$1") ?? null, edition, finish, reason]));
    return { table: "catalog_photo_labels", key, data: { kind: "missing-front", printing, where, reason, shown } };
}

export const reportPhotoGap: RequestHandler = (req, res) => {
    const batch: unknown[] = Array.isArray(req.body) ? req.body : [req.body];
    if (batch.length < 1 || batch.length > photoGapBatchSize) { res.sendStatus(400); return; }
    const rows = new Map<string, Observation>();
    for (const entry of batch) {
        const row = gapObservation(entry);
        if (!row) { res.sendStatus(400); return; }
        rows.set(row.key, row);
    }
    for (const row of rows.values()) {
        console.info("catalog-photo-gap", JSON.stringify(row.data));
        observe(() => row);
    }
    res.sendStatus(204);
};
