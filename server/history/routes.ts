import { Router, type NextFunction, type Request, type Response } from "express";
import type { CardSearchRequest } from "../../shared/card-search.ts";
import { cardLine, displayName, gradeCondition, type SavedGrade } from "../../shared/collection/saved-grade.ts";
import { HISTORY_KINDS, type CopyNow, type HistoryEntry, type HistoryCards, type HistoryPage, type HistoryPicture, type PastCopy, type Recheck } from "../../shared/history.ts";
import { fitsSaved, readSaved, savedEntry } from "../../shared/saved-words.ts";
import { savedGrades } from "../grading/saved-grades.ts";
import { current, lines } from "./lines.ts";
import { putAway, type PutAwayStore } from "./put-away.ts";
import { PAGE, pastSearches, type PastSearches } from "./store.ts";

// GET    /api/history?kind&q&before   the signed-in person's past searches and grades, newest first, a card's Find and Value lookups on one line. A search (q) finds archived ones too;
//                                     archived=1 lists only those
//                                     hide=flip leaves saved flips out of it all, here and in /cards
// GET    /api/history/cards           what the search box can finish and offer: every one's card, set and condition
// GET    /api/history/:id             one Find, Check value or Flip result as it was (grades open from /api/my-grades)
// POST   /api/history/:id/recheck     which of a recent Find search's copies eBay still offers, and for how much now. Nothing is saved
// GET    /api/history/:id/picture     where to find the catalog picture of the card a Find search was for
// PATCH  /api/history { ids, put }    puts searches and grades in the archive ("archived"), deletes them ("deleted"), or puts them back (null)

/** More than anyone has, so a search looks through everything. */
const ALL = 20_000;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const gradeEntry = (grade: SavedGrade): HistoryEntry => ({ id: grade.id, kind: "grade", at: grade.gradedAt, name: displayName(grade), detail: cardLine(grade),
    imageUrl: grade.thumbnailUrl, result: { kind: "grade", psa: grade.psa, cgc: grade.cgc, condition: gradeCondition(grade) } });

/** A Find search that named its card up front is saved without a picture, so the picture is looked up when it's shown. */
const pictured = <T extends HistoryEntry>(entry: T): T => entry.kind === "find" ? { ...entry, imageUrl: `/api/history/${entry.id}/picture` } : entry;
const sent = (entry: HistoryEntry): HistoryEntry => ({ ...current(pictured(entry)), ...(entry.also && { also: current(pictured(entry.also)) }) });
/** A Find search shows five. Each costs one eBay call. */
const MOST_RECHECKED = 10, RECHECK_MS = 8_000;

export function historyRoutes({ searches = pastSearches(), grades = savedGrades(), marks = putAway(), picture = async () => undefined, recheck = async () => { throw new Error("eBay can't be read here."); } }: { searches?: PastSearches; grades?: Pick<ReturnType<typeof savedGrades>, "list">; /** The free catalog picture of a searched card (search/catalog/past-picture.ts). */ marks?: Pick<PutAwayStore, "of" | "put">; picture?: (criteria: CardSearchRequest, signal: AbortSignal) => Promise<string | null | undefined>;
    /** Asks eBay about one copy (search/copy-now.ts). `lookup` names the calls' own allowance. */ recheck?: (copy: PastCopy, lookup: string, signal: AbortSignal) => Promise<CopyNow> } = {}) {
    const router = Router();
    router.use((_req, res, next) => {
        res.set("Cache-Control", "private, no-store");
        if (!res.locals.account?.id) { res.status(401).json({ error: "Sign in to see your history." }); return; }
        next();
    });
    /** What the app isn't showing: every saved flip while Flip is hidden (client/src/components/flips/shown.ts). */
    const unshown = async (owner: string, req: Request) => req.query.hide === "flip" ? (await searches.list(owner, { kind: "flip", limit: ALL })).map(entry => entry.id) : [];
    /** Every line that isn't deleted, archived ones too, newest first. They are joined before a filter or a page is cut, so a card's line is the same one wherever it shows. */
    async function everyLine(owner: string, req: Request) {
        const [put, flips] = await Promise.all([marks.of(owner), unshown(owner, req)]), hidden = new Set([...flips, ...[...put].flatMap(([id, is]) => is === "deleted" ? [id] : [])]);
        const [past, graded] = await Promise.all([searches.list(owner, { limit: ALL, skip: [...hidden] }), grades.list(owner)]);
        const entries = [...past, ...graded.map(gradeEntry).filter(entry => !hidden.has(entry.id))].sort((a, b) => b.at.localeCompare(a.at));
        return { put, all: lines(entries, entry => put.get(entry.id)) };
    }
    router.get("/", async (req, res) => {
        const owner: string = res.locals.account.id;
        const kind = HISTORY_KINDS.find(value => value === req.query.kind), text = typeof req.query.q === "string" ? req.query.q.slice(0, 240).trim() : "";
        const before = typeof req.query.before === "string" && Number.isFinite(Date.parse(req.query.before)) ? new Date(req.query.before).toISOString() : undefined;
        const { put, all } = await everyLine(owner, req), isArchived = (entry: HistoryEntry) => put.get(entry.id) === "archived";
        const listed = req.query.archived === "1" ? all.filter(isArchived) : text ? all : all.filter(entry => !isArchived(entry));
        // A search is read the way the box reads it, against the same cards, so its lit words are what is searched.
        const reading = text ? readSaved(text, listed.map(savedEntry)) : null;
        const fits = (entry: HistoryEntry) => [entry, ...entry.also ? [entry.also] : []].some(lookup => !reading || fitsSaved(savedEntry(lookup), reading));
        const asked = listed.filter(entry => (!kind || entry.kind === kind || entry.also?.kind === kind) && (!before || entry.at < before) && fits(entry)), entries = asked.slice(0, PAGE);
        res.json({ entries: entries.map(entry => ({ ...sent(entry), ...(isArchived(entry) && { archived: true as const }) })), archived: all.filter(isArchived).length, next: asked.length > PAGE ? entries.at(-1)!.at : null } satisfies HistoryPage);
    });
    router.get("/cards", async (req, res) => {
        const { put, all } = await everyLine(res.locals.account.id, req);
        res.json({ cards: all.map(entry => ({ ...savedEntry(pictured(entry)), states: [...new Set([entry, ...entry.also ? [entry.also] : []].flatMap(lookup => savedEntry(lookup).states))], kinds: [entry.kind, ...entry.also ? [entry.also.kind] : []], ...(put.get(entry.id) === "archived" && { archived: true as const }) })) } satisfies HistoryCards);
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
        res.json({ ...found, entry: sent(found.entry) });
    });
    router.post("/:id/recheck", async (req, res) => {
        const found = await saved(res.locals.account.id, req.params.id), gone = new AbortController();
        if (found?.search.kind !== "find") { res.status(404).json({ error: "This search isn't in your history." }); return; }
        res.once("close", () => gone.abort());
        const signal = AbortSignal.any([gone.signal, AbortSignal.timeout(RECHECK_MS)]);
        // Only copies that may still be shown are here. One that can't be read is no reason to doubt the others.
        const copies = await Promise.all(found.search.copies.slice(0, MOST_RECHECKED).map(copy =>
            recheck(copy, `${found.entry.id}-recheck`, signal).catch((): CopyNow => ({ itemId: copy.itemId, state: "unknown" }))));
        if (!gone.signal.aborted) res.json({ copies } satisfies Recheck);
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
