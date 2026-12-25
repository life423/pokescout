import { Router, type NextFunction, type Request, type Response } from "express";
import type { CardSearchRequest } from "../../shared/card-search.ts";
import { cardLine, displayName, type SavedGrade } from "../../shared/collection/saved-grade.ts";
import { HISTORY_KINDS, type HistoryEntry, type HistoryKind, type HistoryPage, type HistoryPicture } from "../../shared/history.ts";
import { savedGrades } from "../grading/saved-grades.ts";
import { matches, PAGE, pastSearches, type PastSearches } from "./store.ts";

// GET    /api/history?kind&q&before   the signed-in person's past searches and grades, newest first
// GET    /api/history/:id             one Find, Check value or Flip result as it was (grades open from /api/my-grades)
// GET    /api/history/:id/picture     where to find the catalog picture of the card a Find search was for
// DELETE /api/history { ids }         removes searches from the list (grades are deleted in /api/my-grades)

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const gradeEntry = (grade: SavedGrade): HistoryEntry => ({ id: grade.id, kind: "grade", at: grade.gradedAt, name: displayName(grade), detail: cardLine(grade),
    imageUrl: grade.thumbnailUrl, result: { kind: "grade", psa: grade.psa, cgc: grade.cgc } });

/** A Find search that named its card up front is saved without a picture, so the picture is looked up when it's shown. */
const pictured = (entry: HistoryEntry): HistoryEntry => entry.kind === "find" ? { ...entry, imageUrl: `/api/history/${entry.id}/picture` } : entry;

export function historyRoutes({ searches = pastSearches(), grades = savedGrades(), picture = async () => undefined }: { searches?: PastSearches; grades?: Pick<ReturnType<typeof savedGrades>, "list">; /** The free catalog picture of a searched card (search/catalog/past-picture.ts). */ picture?: (criteria: CardSearchRequest, signal: AbortSignal) => Promise<string | null | undefined> } = {}) {
    const router = Router();
    router.use((_req, res, next) => {
        res.set("Cache-Control", "private, no-store");
        if (!res.locals.account?.id) { res.status(401).json({ error: "Sign in to see your history." }); return; }
        next();
    });
    router.get("/", async (req, res) => {
        const owner: string = res.locals.account.id;
        const kind = HISTORY_KINDS.find(value => value === req.query.kind), text = typeof req.query.q === "string" ? req.query.q.slice(0, 100) : undefined;
        const before = typeof req.query.before === "string" && Number.isFinite(Date.parse(req.query.before)) ? new Date(req.query.before).toISOString() : undefined;
        // One extra says whether there are older ones.
        const [past, graded] = await Promise.all([
            kind === "grade" ? [] : searches.list(owner, { kind: kind as Exclude<HistoryKind, "grade"> | undefined, text, before, limit: PAGE + 1 }),
            kind && kind !== "grade" ? [] : grades.list(owner)]);
        const all = [...past, ...graded.map(gradeEntry).filter(entry => (!before || entry.at < before) && matches(entry, text))].sort((a, b) => b.at.localeCompare(a.at));
        const entries = all.slice(0, PAGE);
        res.json({ entries: entries.map(pictured), next: all.length > PAGE ? entries.at(-1)!.at : null } satisfies HistoryPage);
    });
    router.get("/:id", async (req, res) => {
        const found = uuid.test(req.params.id) ? await searches.get(res.locals.account.id, req.params.id.toLowerCase()) : null;
        if (!found) { res.status(404).json({ error: "This search isn't in your history." }); return; }
        res.json({ ...found, entry: pictured(found.entry) });
    });
    router.get("/:id/picture", async (req, res) => {
        const found = uuid.test(req.params.id) ? await searches.get(res.locals.account.id, req.params.id.toLowerCase()) : null;
        if (!found || !("criteria" in found.search)) { res.sendStatus(404); return; }
        const url = await picture(found.search.criteria, AbortSignal.timeout(6_000)).catch(() => undefined);
        // The address, not a redirect: the page asks with the app's marker header, and a request carrying it can't follow to another site.
        const shown = url === undefined ? found.entry.imageUrl : url;
        if (shown) res.set("Cache-Control", "private, max-age=86400");
        res.json({ url: shown ?? null } satisfies HistoryPicture);
    });
    router.delete("/", async (req, res) => {
        const ids: unknown = req.body?.ids;
        if (!Array.isArray(ids) || !ids.length || ids.length > 1000 || !ids.every(id => typeof id === "string" && uuid.test(id))) { res.status(400).json({ error: "Choose searches to remove." }); return; }
        await searches.remove(res.locals.account.id, ids.map((id: string) => id.toLowerCase()));
        res.json({ ok: true });
    });
    router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
        if (res.headersSent) { next(error); return; }
        console.error("History failed:", error instanceof Error ? error.message : error);
        res.status(503).json({ error: "Your history can't be reached right now. Try again in a few minutes." });
    });
    return router;
}
