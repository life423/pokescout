import { CONDITION_CODES } from "../../shared/photo-grade.ts";
import { Router } from "express";
import { isMoverDirection, isMoverWindow, listKey, type MoversResponse, type MoversSnapshot } from "../../shared/movers/types.ts";
import { archivedLists } from "./mixed.ts";
import { MIN_PRICE } from "./rank.ts";
import { createMoversStore, type MoversStore } from "./store.ts";
import { printingPhoto } from "../../shared/catalog-photo.ts";
import type { PhotoPrinting } from "../../shared/catalog-photo-gap.ts";
import { moverPhotoPrinting, rowEdition } from "../../shared/movers/photo.ts";
import { catalogLibrary } from "../db/catalog-images.ts";
import { savedPictures } from "../db/saved-card-pictures.ts";

// Serves the saved snapshot only. Nothing here calls JustTCG.
// GET /?window=7d&direction=up&limit=50|100&min_price=20

const FLOORS = [20, 50, 100, 250, 500];

// The reviewed scan table has no finish column. Only fill gaps for the original
// Base Set where the full number identifies the finish. Keep variant names intact.
function reviewedBaseScan(printing: PhotoPrinting, name: string) {
    const { number, set, edition, finish } = printing;
    if (!number || !/^base set$/i.test(set) || !/^\d{1,3}\/102$/.test(number)) return;
    const position = Number(number.split("/")[0]);
    if (finish !== (position <= 16 ? "holo" : "non-holo")) return;
    const suffix = name.match(/\((\d+[a-z]?)\)\s*$/i);
    if (suffix && Number(suffix[1]) !== position) return;
    if (/[★δ♀♂]/i.test(name)) return;
    if (edition !== "first-edition" && edition !== "unlimited" && edition !== "shadowless") return;
    return printingPhoto({ name: printing.name, set, number }, edition);
}

export function createMoversRouter(options: { store?: MoversStore; cacheMs?: number; now?: () => number } = {}) {
    const store = options.store ?? createMoversStore();
    const cacheMs = options.cacheMs ?? 60_000;
    const now = options.now ?? Date.now;
    let cached: { at: number; snapshot: MoversSnapshot | null } | null = null;
    async function snapshot(): Promise<MoversSnapshot | null> {
        if (cached && now() - cached.at < cacheMs) return cached.snapshot;
        const value = await store.load();
        cached = { at: now(), snapshot: value };
        return value;
    }

    let legacy: { date: string; result: ReturnType<typeof archivedLists> } | undefined;
    const router = Router();
    router.get("/", async (req, res) => {
        const window = isMoverWindow(req.query.window) ? req.query.window : "7d";
        const direction = isMoverDirection(req.query.direction) ? req.query.direction : "up";
        const limit = req.query.limit === "100" ? 100 : 50;
        const floor = Number(req.query.min_price);
        const minPrice = FLOORS.includes(floor) ? floor : MIN_PRICE;
        const requested = req.query.condition ?? "NM";
        const condition = requested === "all" ? "all" : CONDITION_CODES.find(code => code === requested);
        if (!condition) {
            res.status(400).json({ error: "Unknown mover condition." });
            return;
        }
        let latest: MoversSnapshot | null;
        try { latest = await snapshot(); }
        catch {
            res.status(503).json({ error: "Movers are unavailable right now." });
            return;
        }
        let lists = latest?.lists;
        let archivedSubset = false;
        if (latest && condition !== "NM") {
            lists = condition === "all" ? latest.mixedLists : latest.conditionLists?.[condition];
            if (!lists && window === "24h") {
                if (legacy?.date !== latest.generatedAt) {
                    legacy = { date: latest.generatedAt, result: archivedLists(latest) };
                }
                try { lists = (await legacy.result)?.[condition]; archivedSubset = !!lists; }
                catch {
                    legacy = undefined;
                    res.status(503).json({ error: "Condition prices are temporarily unavailable." });
                    return;
                }
            }
        }
        if (!Array.isArray(lists?.[listKey(window, direction)])) lists = undefined;
        const photos = latest && lists && lists !== latest.lists
            ? new Map(Object.values(latest.lists).flat().map(row => [row.tcgplayerId + "|" + row.printing, row.imageUrl]))
            : null;
        const body: MoversResponse = latest && lists
            ? { status: "ready", ...(archivedSubset && { archivedSubset }), generatedAt: latest.generatedAt, window, direction, minPrice,
                rows: lists[listKey(window, direction)].filter(row => row.price >= minPrice).slice(0, limit).map(row => {
                    const printing = moverPhotoPrinting(row), referencePhotoUrl = catalogLibrary.lookupPrinting(printing) ?? savedPictures.lookup(printing, rowEdition(row));
                    const imageUrl = photos?.get(row.tcgplayerId + "|" + row.printing) ?? row.imageUrl ?? reviewedBaseScan(printing, row.name);
                    return { ...row, ...(imageUrl && { imageUrl }), ...(referencePhotoUrl && { referencePhotoUrl }) };
                }) }
            : { status: "pending", ...(latest && { conditionUnavailable: true }), generatedAt: null, window, direction, minPrice, rows: [] };
        res.set("Cache-Control", "private, max-age=60").json(body);
    });
    return router;
}
