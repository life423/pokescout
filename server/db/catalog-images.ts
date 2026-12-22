import { createHash } from "node:crypto";
import type { RequestHandler } from "express";
import sql from "mssql";
import { compareCardNumbers, normalizeCardNumber } from "../../shared/card-number.ts";
import type { PhotoPrinting } from "../../shared/catalog-photo-gap.ts";
import type { CatalogChoice } from "../../shared/search-plan.ts";
import { referenceEdition, type PhotoEdition } from "../../shared/catalog-photo.ts";
import { dbSettings } from "./config.ts";
import { getPool } from "./pool.ts";

export interface CatalogFront {
    catalogId: string; language: "en"; name: string; set: string; number: string;
    edition: PhotoEdition; finish: CatalogChoice["finishes"][number];
    digest: string; width: number; height: number;
}
type Card = Pick<CatalogChoice, "name" | "set" | "number"> & { catalogId?: string };
const key = (id: string, edition: string, finish: string) => [id, edition, finish].join("/");
const digestPattern = /^[a-f0-9]{64}$/;
const validKey = (id: string, edition: string, finish: string) =>
    /^pkmnprices-[1-9]\d{0,14}$/.test(id) && ["first-edition","unlimited","shadowless"].includes(edition)
    && ["non-holo","holo","reverse-holo"].includes(finish);
const text = (s: string) => typeof s === "string" && s.trim().length > 0 && s.length <= 120 && !/[\u0000-\u001f]/.test(s);
export const validFront = (r: CatalogFront) => validKey(r.catalogId, r.edition, r.finish) &&
    r.language === "en" && text(r.name) && text(r.set) && digestPattern.test(r.digest) &&
    /^[A-Z]{0,5}\d{1,6}\/[A-Z]{0,5}\d{1,6}$/i.test(r.number) &&
    Number.isInteger(r.width) && r.width >= 200 && r.width <= 1600 &&
    Number.isInteger(r.height) && r.height >= 280 && r.height <= 2200;
const normalize = (s: string) => s.normalize("NFC").trim().toLowerCase().replace(/\s+/g, " ");
const setName = (s: string) => normalize(s).replace(/^base$/, "base set");
const imageUrl = (r: CatalogFront) => "/catalog/images/" + r.digest + ".webp";
const cacheMs = 120_000;
function printingKey(row: Pick<PhotoPrinting, "name" | "set" | "number" | "edition" | "finish">) {
    if (!row.edition || !row.finish || !row.number || !/^#?[A-Z]*\d+\/[A-Z]*\d+$/i.test(row.number)) return;
    return JSON.stringify([normalize(row.name), setName(row.set), normalizeCardNumber(row.number), row.edition, row.finish]);
}

// The cached index is metadata only. Find and Value never await the database here.
// While refreshing, an old reference is only a hint. Neither HTTP route can
// return its metadata or bytes until the active index has revalidated.
export function createCatalogLibrary(load: () => Promise<CatalogFront[]>, read: (hash: string) => Promise<Buffer | null>,
    now: () => number = Date.now) {
    let index = new Map<string,CatalogFront>();
    let printings = new Map<string, CatalogFront | null>();
    let hashes = new Set<string>();
    let expires = 0, loading: Promise<void> | undefined;
    const images = new Map<string,Promise<Buffer | null>>();
    function refresh() {
        if (loading) return loading;
        if (now() < expires) return Promise.resolve();
        images.clear();
        loading = Promise.resolve().then(load).then(rows => {
            const next = new Map<string,CatalogFront>();
            const byPrinting = new Map<string, CatalogFront | null>();
            for (const r of rows) {
                if (!validFront(r)) continue;
                const id = key(r.catalogId, r.edition, r.finish);
                if (next.has(id)) throw Error("Conflicting active catalog images");
                next.set(id,r);
                const identity = printingKey(r)!;
                byPrinting.set(identity, byPrinting.has(identity) ? null : r);
            }
            index = next;
            printings = byPrinting;
            hashes = new Set([...index.values()].map(r=>r.digest));
            expires = now() + cacheMs;
        }).catch(() => { index.clear(); printings.clear(); hashes.clear(); expires = now() + 10_000; }).finally(() => { loading = undefined; });
        return loading;
    }
    function lookup(card: Card, edition?: string | null, finish?: string) {
        if (!card.catalogId || !edition || !finish || !validKey(card.catalogId, edition, finish)) return;
        if (now() >= expires) void refresh();
        const r = index.get(key(card.catalogId,edition,finish));
        if (r && normalize(r.name) === normalize(card.name) && setName(r.set) === setName(card.set)
            && /^[A-Z]*\d+\/[A-Z]*\d+$/i.test(card.number) && compareCardNumbers(r.number,card.number) === true)
            return { url:imageUrl(r), edition:r.edition, finish:r.finish };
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
        res.json({ catalogId, language, name, set, number, edition, finish, width, height, url:imageUrl(row) });
    };
    const image: RequestHandler = async (req,res) => {
        res.set({ "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff", "Cross-Origin-Resource-Policy":"same-origin" });
        const hash = req.params.digest;
        if (typeof hash !== "string" || !digestPattern.test(hash)) { res.sendStatus(404); return; }
        if (await available(refresh()) === null) { res.sendStatus(503); return; }
        if (!hashes.has(hash)) { res.sendStatus(404); return; }
        let pending = images.get(hash);
        if (!pending) {
            if (images.size >= 16) images.delete(images.keys().next().value!);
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
        if (!identity) return;
        if (now() >= expires) void refresh();
        const row = printings.get(identity);
        return row ? imageUrl(row) : undefined;
    }
    return { refresh, lookup, lookupPrinting, metadata, image };
}

export const catalogLibrary = createCatalogLibrary(async () => {
    const settings = dbSettings();
    if (!settings) return [];
    const pool = await getPool(settings);
    const rows = await pool.request().query<CatalogFront>(`SELECT catalog_id AS catalogId, lang AS language,
        card_name AS name, set_name AS [set], collector_number AS number, edition, finish, image_sha AS digest,
        width, height FROM catalog.reference_images WHERE revoked_at IS NULL AND lang = 'en'`);
    return rows.recordset;
}, async hash => {
    const settings = dbSettings();
    if (!settings) return null;
    const pool = await getPool(settings);
    const rows = await pool.request().input("hash", sql.Char(64), hash).query<{webp:Buffer}>(
        "SELECT webp FROM catalog.reference_images WHERE image_sha = @hash AND revoked_at IS NULL");
    return rows.recordset[0]?.webp ?? null;
});

export function referenceForChoice(card: CatalogChoice, edition?: string, finish?: string, library = catalogLibrary): CatalogChoice {
    const selected = finish && finish !== "any" ? finish : card.finishes.length === 1 ? card.finishes[0] : undefined;
    const wanted = referenceEdition(card.set, edition, card.edition);
    if (!selected || !card.finishes.some(f => f === selected) || card.edition && card.edition !== wanted) return card;
    const referenceImage = library.lookup(card,wanted,selected);
    return referenceImage ? { ...card, referenceImage } : card;
}
