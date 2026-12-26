import { Router, type NextFunction, type Request, type Response } from "express";
import type { CardSearchRequest } from "../../shared/card-search.ts";
import { cardLine, displayName, type SavedGrade } from "../../shared/collection/saved-grade.ts";
import { HISTORY_KINDS, type HistoryEntry, type HistoryKind, type HistoryCards, type HistoryPage, type HistoryPicture, type PutAway } from "../../shared/history.ts";
import { fitsSaved, readSaved, savedEntry } from "../../shared/saved-words.ts";
import { savedGrades } from "../grading/saved-grades.ts";
import { putAway, type PutAwayStore } from "./put-away.ts";
import { PAGE, pastSearches, type PastSearches } from "./store.ts";

// GET    /api/history?kind&q&before   the signed-in person's past searches and grades, newest first. A search (q) finds archived ones too;
//                                     archived=1 lists only those
//                                     hide=flip leaves saved flips out of it all, here and in /cards
// GET    /api/history/cards           what the search box can finish and offer: every one's card, set and condition
// GET    /api/history/:id             one Find, Check value or Flip result as it was (grades open from /api/my-grades)
// GET    /api/history/:id/picture     where to find the catalog picture of the card a Find search was for
// PATCH  /api/history { ids, put }    puts searches and grades in the archive ("archived"), deletes them ("deleted"), or puts them back (null)

/** More than anyone has, so a search looks through everything. */
const ALL = 20_000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const gradeEntry = (grade: SavedGrade): HistoryEntry => ({ id: grade.id, kind: "grade", at: grade.gradedAt, name: displayName(grade), detail: cardLine(grade),
    imageUrl: grade.thumbnailUrl, result: { kind: "grade", psa: grade.psa, cgc: grade.cgc } });

/** A Find search that named its card up front is saved without a picture, so the picture is looked up when it's shown. */
const pictured = (entry: HistoryEntry): HistoryEntry => entry.kind === "find" ? { ...entry, imageUrl: `/api/history/${entry.id}/picture` } : entry;

export function historyRoutes({ searches = pastSearches(), grades = savedGrades(), marks = putAway(), picture = async () => undefined }: { searches?: PastSearches; grades?: Pick<ReturnType<typeof savedGrades>, "list">; /** The free catalog picture of a searched card (search/catalog/past-picture.ts). */ marks?: Pick<PutAwayStore, "of" | "put">; picture?: (criteria: CardSearchRequest, signal: AbortSignal) => Promise<string | null | undefined> } = {}) {
    const router = Router();
    router.use((_req, res, next) => {
        res.set("Cache-Control", "private, no-store");
        if (!res.locals.account?.id) { res.status(401).json({ error: "Sign in to see your history." }); return; }
        next();
    });
    /** Newest first. */
    const everything = async (owner: string, hidden: ReadonlySet<string>) => {
        const [past, graded] = await Promise.all([searches.list(owner, { limit: ALL, skip: [...hidden] }), grades.list(owner)]);
        return [...past, ...graded.map(gradeEntry).filter(entry => !hidden.has(entry.id))].sort((a, b) => b.at.localeCompare(a.at));
    };
    /** What the app isn't showing: every saved flip while Flip is hidden (client/src/components/flips/shown.ts). */
    const unshown = async (owner: string, req: Request) => req.query.hide === "flip" ? (await searches.list(owner, { kind: "flip", limit: ALL })).map(entry => entry.id) : [];
    router.get("/", async (req, res) => {
        const owner: string = res.locals.account.id;
        const kind = HISTORY_KINDS.find(value => value === req.query.kind), text = typeof req.query.q === "string" ? req.query.q.slice(0, 240).trim() : "";
        const before = typeof req.query.before === "string" && Number.isFinite(Date.parse(req.query.before)) ? new Date(req.query.before).toISOString() : undefined;
        const [put, flips] = await Promise.all([marks.of(owner), unshown(owner, req)]), gone = new Set(flips), are = (state: PutAway) => [...put].flatMap(([id, is]) => is === state && !gone.has(id) ? [id] : []);
        const archive = req.query.archived === "1", archived = are("archived"), hidden = new Set([...flips, ...are("deleted"), ...archive || text ? [] : archived]), chosen = archive ? new Set(archived) : null;
        const asked = (entry: HistoryEntry) => (!kind || entry.kind === kind) && (!chosen || chosen.has(entry.id)) && (!before || entry.at < before);
        let all: HistoryEntry[];
        if (text) {
            // Read the way the box reads it, against the same cards, so its lit words are what is searched.
            const found = await everything(owner, hidden), cards = found.map(savedEntry), reading = readSaved(text, cards);
            all = found.filter((entry, index) => asked(entry) && fitsSaved(cards[index]!, reading));
        } else {
            // One extra says whether there are older ones.
            const [past, graded] = await Promise.all([
                kind === "grade" ? [] : searches.list(owner, { kind: kind as Exclude<HistoryKind, "grade"> | undefined, before, limit: PAGE + 1, skip: [...hidden], ...(archive && { only: archived }) }),
                kind && kind !== "grade" ? [] : grades.list(owner)]);
            all = [...past, ...graded.map(gradeEntry).filter(entry => !hidden.has(entry.id) && asked(entry))].sort((a, b) => b.at.localeCompare(a.at));
        }
        const entries = all.slice(0, PAGE);
        res.json({ entries: entries.map(entry => ({ ...pictured(entry), ...(put.get(entry.id) === "archived" && { archived: true as const }) })), archived: archived.length, next: all.length > PAGE ? entries.at(-1)!.at : null } satisfies HistoryPage);
    });
    router.get("/cards", async (req, res) => {
        const owner: string = res.locals.account.id, [put, flips] = await Promise.all([marks.of(owner), unshown(owner, req)]);
        const found = await everything(owner, new Set([...flips, ...[...put].flatMap(([id, is]) => is === "deleted" ? [id] : [])]));
        res.json({ cards: found.map(entry => ({ ...savedEntry(pictured(entry)), kind: entry.kind, ...(put.get(entry.id) === "archived" && { archived: true as const }) })) } satisfies HistoryCards);
    });
    /** Null for one that isn't theirs or that they deleted. */
    async function saved(owner: string, id: string) {
        if (!uuid.test(id)) return null;
        const [found, put] = await Promise.all([searches.get(owner, id.toLowerCase()), marks.of(owner)]);
        return put.get(id.toLowerCase()) === "deleted" ? null : found;
    }
    router.get("/:id", async (req, res) => {
        const found = await saved(res.locals.account.id, req.params.id);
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
    router.patch("/", async (req, res) => {
        const ids: unknown = req.body?.ids, put: unknown = req.body?.put;
        if (!Array.isArray(ids) || !ids.length || ids.length > 1000 || !ids.every(id => typeof id === "string" && uuid.test(id))
            || put !== "archived" && put !== "deleted" && put !== null) { res.status(400).json({ error: "Choose what to archive or delete." }); return; }
        await marks.put(res.locals.account.id, ids.map((id: string) => id.toLowerCase()), put);
        res.json({ ok: true });
    });
    router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
        if (res.headersSent) { next(error); return; }
        console.error("History failed:", error instanceof Error ? error.message : error);
        res.status(503).json({ error: "Your history can't be reached right now. Try again in a few minutes." });
    });
    return router;
}
