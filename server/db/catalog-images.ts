import { createHash } from "node:crypto";
import type { RequestHandler } from "express";
import sql from "mssql";
import { normalizeCardNumber } from "../../shared/card-number.ts";
import type { PhotoPrinting } from "../../shared/catalog-photo-gap.ts";
import type { CatalogChoice } from "../../shared/search-plan.ts";
import { referenceEdition, type PhotoEdition } from "../../shared/catalog-photo.ts";
import { dbSettings } from "./config.ts";
import { getPool } from "./pool.ts";
import { savedPictures, type SavedPictures } from "./saved-card-pictures.ts";

export interface CatalogFront {
    catalogId: string; language: "en"; name: string; set: string; number: string;
    edition: PhotoEdition; finish: CatalogChoice["finishes"][number];
    digest: string; width: number; height: number;
    /** "made": drawn by us from another edition's scan by removing its stamp. Absent or "scan": a picture of the real card. */
    origin?: "scan" | "made";
    /** Taken out of use. Never shown; its old address leads to the picture now used for the same printing. */
    retired?: boolean;
}
type Card = Pick<CatalogChoice, "name" | "set" | "number"> & { catalogId?: string };
const key = (id: string, edition: string, finish: string) => [id, edition, finish].join("/");
const digestPattern = /^[a-f0-9]{64}$/;
const validKey = (id: string, edition: string, finish: string) =>
    /^(?:(?:pkmnprices|tcgplayer)-[1-9]\d{0,14}|tcgdex-[a-z]+(?:\d+(?:\.5)?)?p?-[A-Z]{0,4}\d{1,4})$/.test(id) && ["first-edition","unlimited","shadowless"].includes(edition)
    && ["non-holo","holo","reverse-holo"].includes(finish);
// A fraction ("17/130", "75a/98"), a promo number with no total ("BW19", "XY177a"), or a three-digit promo ("012").
const cardNumber = (number: string, set: string) =>
    /^[A-Z]{0,5}\d{1,6}[a-z]?\/[A-Z]{0,5}\d{1,6}$/i.test(number) ||
    // AR1 and AR2 are complete collector numbers in Arceus, not partial fractions.
    (/^(?:(?:pl|platinum)[\s:-]+)?arceus$/i.test(set) && /^AR[12]$/i.test(number)) ||
    (/\bpromo(?:s|tional)?\b/i.test(set) && /^(?:[A-Z]{1,5}\d{1,4}[a-z]?|\d{3})$/i.test(number));
const text = (s: string) => typeof s === "string" && s.trim().length > 0 && s.length <= 120 && !/[\u0000-\u001f]/.test(s);
export const validFront = (r: CatalogFront) => validKey(r.catalogId, r.edition, r.finish) &&
    r.language === "en" && text(r.name) && text(r.set) && digestPattern.test(r.digest) &&
    cardNumber(r.number, r.set) &&
    Number.isInteger(r.width) && r.width >= 200 && r.width <= 1600 &&
    Number.isInteger(r.height) && r.height >= 280 && r.height <= 2200 && [undefined, "scan", "made"].includes(r.origin);
const normalize = (s: string) => s.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
const setName = (s: string) => normalize(s).replace(/^base$/, "base set");
const plainName = (s: string) => s.normalize("NFKD").toLowerCase().replace(/[^a-z0-9★δ♀♂]+/g, "");
const imageUrl = (r: CatalogFront) => "/catalog/images/" + r.digest + ".webp";
const cacheMs = 120_000;
/** About 20 MB of pictures at 100 KB each. */
const CACHED_IMAGES = 200;
function printingKey(row: Pick<PhotoPrinting, "name" | "set" | "number" | "edition" | "finish">) {
    if (!row.edition || !row.finish || !row.number || !cardNumber(row.number.replace(/^#/, ""), row.set)) return;
    // Catalogs differ on punctuation ("Unown [A]", "Lt. Surge's"), so a name is compared by its letters and digits.
    return JSON.stringify([plainName(row.name), setName(row.set), normalizeCardNumber(row.number), row.edition, row.finish]);
}

// The cached index is metadata only. Find and Value never await the database here.
// While refreshing, an old reference is only a hint. Neither HTTP route can
// return its metadata or bytes until the active index has revalidated.
export function createCatalogLibrary(load: () => Promise<CatalogFront[]>, read: (hash: string) => Promise<Buffer | null>,
    now: () => number = Date.now) {
    let index = new Map<string,CatalogFront>();
    let printings = new Map<string, CatalogFront | null>();
    let hashes = new Set<string>();
    let retired = new Map<string, CatalogFront>();
    let expires = 0, loading: Promise<void> | undefined;
    const images = new Map<string,Promise<Buffer | null>>();
    function refresh() {
        if (loading) return loading;
        if (now() < expires) return Promise.resolve();
        loading = Promise.resolve().then(load).then(rows => {
            const next = new Map<string,CatalogFront>();
            const byPrinting = new Map<string, CatalogFront | null>();
            const old = new Map<string, CatalogFront>();
            for (const r of rows) {
                if (!validFront(r)) continue;
                if (r.retired) { old.set(r.digest, r); continue; }
                const id = key(r.catalogId, r.edition, r.finish);
                if (next.has(id)) throw Error("Conflicting active catalog images");
                next.set(id,r);
                const identity = printingKey(r)!;
                byPrinting.set(identity, byPrinting.has(identity) ? null : r);
            }
            index = next;
            printings = byPrinting;
            retired = old;
            hashes = new Set([...index.values()].map(r=>r.digest));
            for (const hash of images.keys()) if (!hashes.has(hash)) images.delete(hash);
            expires = now() + cacheMs;
        }).catch(() => { index.clear(); printings.clear(); hashes.clear(); retired.clear(); expires = now() + 10_000; }).finally(() => { loading = undefined; });
        return loading;
    }
    function lookup(card: Card, edition?: string | null, finish?: string) {
        if (!edition || !finish) return;
        if (now() >= expires) void refresh();
        const found = (r: CatalogFront) => ({ url: imageUrl(r), edition: r.edition, finish: r.finish, ...(r.origin === "made" && { made: true as const }) });
        // A picture filed under the free catalog's id serves this printing whichever catalog found the card.
        const identity = printingKey({ ...card, edition, finish });
        if (!identity) return;
        const shared = printings.get(identity);
        const r = card.catalogId && validKey(card.catalogId, edition, finish) ? index.get(key(card.catalogId,edition,finish)) : undefined;
        if (r && normalize(r.name) === normalize(card.name) && printingKey(r) === identity)
            return found(r);
        if (card.catalogId?.startsWith("tcgplayer-")) return;
        if (shared?.catalogId.startsWith("tcgdex-")) return found(shared);
    }
    function replacement(hash: string) {
        const old = retired.get(hash);
        if (!old) return;
        const identity = printingKey(old)!;
        const current = index.get(key(old.catalogId, old.edition, old.finish));
        if (current) return printingKey(current) === identity ? current : undefined;
        const shared = printings.get(identity);
        if (!old.catalogId.startsWith("tcgplayer-") && !shared?.catalogId.startsWith("tcgplayer-")) return shared;
    }
    // Sleeping SQL must not keep a browser waiting for a decorative resource.
    async function available<T>(task: Promise<T>): Promise<T | null> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([task, new Promise<null>(resolve => {
                timer = setTimeout(() => resolve(null), 1500);
            })]);
        } finally { clearTimeout(timer); }
    }
    const metadata: RequestHandler = async (req,res) => {
        res.set("Cache-Control","private, no-store");
        const { id, edition, finish } = req.params;
        if (typeof id !== "string" || typeof edition !== "string" || typeof finish !== "string" || !validKey(id,edition,finish)) { res.sendStatus(404); return; }
        if (await available(refresh()) === null) { res.sendStatus(503); return; }
        const row = index.get(key(id,edition,finish));
        if (!row) { res.sendStatus(404); return; }
        const { catalogId, language, name, set, number, width, height } = row;
        res.json({ catalogId, language, name, set, number, edition, finish, width, height, origin: row.origin ?? "scan", url:imageUrl(row) });
    };
    const image: RequestHandler = async (req,res) => {
        res.set({ "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff", "Cross-Origin-Resource-Policy":"same-origin" });
        const hash = req.params.digest;
        if (typeof hash !== "string" || !digestPattern.test(hash)) { res.sendStatus(404); return; }
        if (await available(refresh()) === null) { res.sendStatus(503); return; }
        if (!hashes.has(hash)) {
            // Saved lookups keep the address they were given, so a replaced picture's address has to keep working.
            const current = replacement(hash);
            if (current) res.redirect(302, imageUrl(current)); else res.sendStatus(404);
            return;
        }
        let pending = images.get(hash);
        if (!pending) {
            if (images.size >= CACHED_IMAGES) images.delete(images.keys().next().value!);
            pending = Promise.resolve().then(() => read(hash)).then(bytes =>
                bytes && bytes.length <= 2_097_152 && bytes.toString("ascii",0,4) === "RIFF" &&
                bytes.toString("ascii",8,12) === "WEBP" && createHash("sha256").update(bytes).digest("hex") === hash ? bytes : null
            ).catch(() => null);
            images.set(hash, pending);
        }
        const bytes = await available(pending);
        if (!bytes || !hashes.has(hash) || now() >= expires) {
            if (images.get(hash) === pending) images.delete(hash);
            res.sendStatus(404); return;
        }
        res.set("Cache-Control","private, max-age=" + Math.max(0, Math.floor((expires-now())/1000)) + ", must-revalidate");
        res.type("image/webp").send(bytes);
    };
    function lookupPrinting(printing: PhotoPrinting) {
        const identity = printingKey(printing);
        if (!identity || !printing.edition || !printing.finish) return;
        if (now() >= expires) void refresh();
        // The same printed text can appear on distinct TCGplayer products.
        const product = printing.tcgplayerId && index.get(key("tcgplayer-" + printing.tcgplayerId, printing.edition, printing.finish));
        if (product) return printingKey(product) === identity ? imageUrl(product) : undefined;
        const row = printings.get(identity);
        return row && !row.catalogId.startsWith("tcgplayer-") ? imageUrl(row) : undefined;
    }
    return { refresh, lookup, lookupPrinting, metadata, image };
}

export const catalogLibrary = createCatalogLibrary(async () => {
    const settings = dbSettings();
    if (!settings) return [];
    const pool = await getPool(settings);
    const rows = await pool.request().query<CatalogFront>(`SELECT catalog_id AS catalogId, lang AS language,
        card_name AS name, set_name AS [set], collector_number AS number, edition, finish, image_sha AS digest,
        width, height, origin, CAST(IIF(revoked_at IS NULL, 0, 1) AS bit) AS retired
        FROM catalog.reference_images WHERE lang = 'en'`);
    return rows.recordset;
}, async hash => {
    const settings = dbSettings();
    if (!settings) return null;
    const pool = await getPool(settings);
    const rows = await pool.request().input("hash", sql.Char(64), hash).query<{webp:Buffer}>(
        "SELECT webp FROM catalog.reference_images WHERE image_sha = @hash AND revoked_at IS NULL");
    return rows.recordset[0]?.webp ?? null;
});

/** Adds our own picture of the card, and one saved on this computer, for the page to show ahead of the catalogs' addresses. */
export function referenceForChoice(card: CatalogChoice, edition?: string, finish?: string, library = catalogLibrary, saved: Pick<SavedPictures, "lookup"> = savedPictures): CatalogChoice {
    const shows = referenceEdition(card.set, edition, card.edition), url = shows && (!card.edition || card.edition === shows) ? saved.lookup(card, shows) : undefined;
    return withReference(url ? { ...card, savedImage: { url, edition: shows! } } : card, edition, finish, library);
}
function withReference(card: CatalogChoice, edition: string | undefined, finish: string | undefined, library: typeof catalogLibrary): CatalogChoice {
    const selected = finish && finish !== "any" ? finish : card.finishes.length === 1 ? card.finishes[0] : undefined;
    const wanted = referenceEdition(card.set, edition, card.edition);
    if (!selected || !card.finishes.some(f => f === selected) || card.edition && card.edition !== wanted) return card;
    const referenceImage = library.lookup(card,wanted,selected);
    return referenceImage ? { ...card, referenceImage } : card;
}
