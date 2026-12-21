import { Router, type ErrorRequestHandler } from "express";
import type { SniperJob } from "../../shared/sniper.ts";
import { trackSharedWork } from "../lib/shared-work.ts";
import { GroupError, type SnipeGroups } from "./groups.ts";
import type { SnipeOutcomes } from "./outcomes.ts";

/** Groups and results for the snipe list. Placing and cancelling snipes stays on /api/sniper. */
export function snipeRoutes({ groups, outcomes, jobs, changed }: {
    groups: SnipeGroups;
    outcomes: Pick<SnipeOutcomes, "list">;
    jobs: () => Promise<SniperJob[]>;
    /** Called after a group changes so win limits are checked again. */
    changed: () => Promise<unknown> | void;
}) {
    const router = Router();
    router.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
    router.get("/", async (_req, res) => {
        const [list, saved, results] = await Promise.all([jobs(), groups.list(), outcomes.list()]);
        res.json({ jobs: list, groups: saved, outcomes: results });
    });
    const after = async <T>(work: Promise<T>) => { const result = await trackSharedWork(work); await changed(); return result; };
    router.post("/groups", async (req, res) => { res.status(201).json({ group: await after(groups.create(req.body ?? {})) }); });
    router.patch("/groups/:id", async (req, res) => {
        const { name, winLimit } = req.body ?? {};
        res.json({ group: await after(groups.update(req.params.id, { name, winLimit })) });
    });
    router.delete("/groups/:id", async (req, res) => { await after(groups.remove(req.params.id)); res.status(204).end(); });
    router.post("/groups/:id/snipes", async (req, res) => {
        const jobId: unknown = req.body?.jobId;
        if (typeof jobId !== "string" || !jobId) throw new GroupError("Choose a snipe to add.");
        res.json({ group: await after(groups.addJob(req.params.id, jobId)) });
    });
    router.delete("/groups/:id/snipes/:jobId", async (req, res) => {
        res.json({ group: await after(groups.removeJob(req.params.id, req.params.jobId)) });
    });
    const onError: ErrorRequestHandler = (err, _req, res, next) => {
        if (res.headersSent) { next(err); return; }
        if (err instanceof GroupError && err.status < 500) { res.status(err.status).json({ error: err.message, code: "SNIPE_GROUP" }); return; }
        console.error("Snipe groups request failed.", err);
        res.status(503).json({ error: "Snipe groups are unavailable right now." });
    };
    router.use(onError);
    return router;
}
