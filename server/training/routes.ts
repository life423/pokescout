import fs from "node:fs/promises";
import path from "node:path";
import { Router } from "express";
import { parseReview } from "../../shared/training.ts";
import { createTrainingStore, type TrainingStore } from "./store.ts";

// The owner's review page for training crops. Mounted behind the administrator check, and only
// useful on the owner's own computer, where the training folder is: the hosted app has none.
//
// GET  /api/training/summary                     counts, and the training folder
// GET  /api/training/crops                       every crop with its labels (re-read, so the intake script's work shows up)
// GET  /api/training/crops/:sheet/:index/image   the crop itself
// GET  /api/training/sheets/:sheet/image         the original photo, smaller, for context
// PUT  /api/training/crops/:sheet/:index/review  the owner's review: { status: "confirmed" | "rejected", ... } or null to undo

const SHEET = /^[0-9a-f]{16}$/, INDEX = /^\d{2}$/;

export function trainingRoutes(store: TrainingStore = createTrainingStore(), now = () => new Date()) {
    const router = Router();
    router.use((_req, res, next) => { res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }); next(); });
    const missing = async () => { try { await fs.access(store.folders.root); return false; } catch { return true; } };

    router.get("/summary", async (_req, res) => {
        if (await missing()) { res.json({ folder: null, crops: 0, confirmed: 0, rejected: 0, toReview: 0, inbox: 0, sheets: 0, closeUps: 0 }); return; }
        store.refresh();
        res.json(await store.summary());
    });
    router.get("/crops", async (_req, res) => {
        if (await missing()) { res.json({ crops: [] }); return; }
        store.refresh();
        res.json({ crops: await store.crops() });
    });
    router.get("/crops/:sheet/:index/image", async (req, res) => {
        const { sheet, index } = req.params;
        const file = SHEET.test(sheet) && INDEX.test(index) ? await store.cropFile(`${sheet}/${index}`) : null;
        if (!file) { res.status(404).json({ error: "No such crop." }); return; }
        res.set("Cache-Control", "private, max-age=300");
        res.sendFile(file, { dotfiles: "deny" }, error => { if (error && !res.headersSent) res.status(404).json({ error: "No such crop." }); });
    });
    router.get("/sheets/:sheet/image", async (req, res) => {
        const sheet = SHEET.test(req.params.sheet) ? (await store.sheets()).find(item => item.id === req.params.sheet) : null;
        const file = sheet && path.resolve(store.folders.root, sheet.source);
        // Only a file inside the training folder, whatever a record says.
        if (!file || !file.startsWith(path.resolve(store.folders.root) + path.sep)) { res.status(404).json({ error: "No such photo." }); return; }
        try {
            const sharp = (await import("sharp")).default;
            const small = await sharp(file).rotate().resize(1200, 1200, { fit: "inside" }).jpeg({ quality: 80 }).toBuffer();
            res.set({ "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=300" }).send(small);
        } catch { res.status(404).json({ error: "The original photo was moved or deleted." }); }
    });
    router.put("/crops/:sheet/:index/review", async (req, res) => {
        const { sheet, index } = req.params;
        if (!SHEET.test(sheet) || !INDEX.test(index)) { res.status(404).json({ error: "No such crop." }); return; }
        const review = req.body?.review === null ? null : parseReview(req.body?.review, now().toISOString());
        if (req.body?.review !== null && !review) { res.status(400).json({ error: "That label couldn't be read. Check the grade and condition." }); return; }
        const crop = await store.review(`${sheet}/${index}`, review);
        if (!crop) { res.status(404).json({ error: "No such crop." }); return; }
        res.json({ crop });
    });
    return router;
}
