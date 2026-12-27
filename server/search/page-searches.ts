import type { createSearchRuns } from "./search-run.ts";

/** Longer than any request can wait to be admitted, and than any search runs. */
const KEEP_MS = 20 * 60_000;

/** One request from one open page: the page's own id, which a reload keeps and a second tab doesn't share, and how many-th request it is. */
export interface PageTurn { page: string; turn: number }
interface Taken { searchId: string; run: string }
/** `ended`: this turn and all before it may no longer start or hold anything. `asking`: `turn` is still being accepted.
 * `left`: its page ended it or asked for something newer. `taken`: the run it started, joined or watches, or the one before it while the same search is being continued. */
interface Page { at: number; ended: number; current?: { turn: number; asking: boolean; left: AbortController; taken?: Taken } }

/** One rule keeps a page's searches from running unseen: an open page has one search, and a newer request from it ends the one before.
 * A run ends once every page that asked for it has ended it, so two tabs, a phone or a test on the same account never stop each other.
 * Requests are counted, so whatever arrives late or out of order can only end what came before it. */
export function createPageSearches(runs: Pick<ReturnType<typeof createSearchRuns>, "position" | "stop">) {
    const pages = new Map<string, Page>(), holders = new Map<string, { at: number; run: string; pages: Set<string> }>();
    const nameOf = (owner: string | undefined, { page }: PageTurn) => `${owner ?? "local"} ${page}`;
    /** A page from before pages had ids. */
    const UNNAMED = "";
    function keep<T extends { at: number }>(kept: Map<string, T>, name: string, value: T): T {
        const now = Date.now();
        // Least recently used first, so this ends at the first one still young.
        for (const [old, { at }] of kept) { if (now - at < KEEP_MS) break; kept.delete(old); }
        kept.delete(name); kept.set(name, value);
        value.at = now;
        return value;
    }
    const pageOf = (name: string) => keep(pages, name, pages.get(name) ?? { at: 0, ended: 0 });
    function letGo(name: string, taken: Taken | undefined) {
        const held = taken && holders.get(taken.searchId);
        if (!taken || held?.run !== taken.run) return;
        held.pages.delete(name);
        if (held.pages.size) return;
        holders.delete(taken.searchId);
        if (runs.position(taken.searchId)?.run === taken.run) runs.stop(taken.searchId);
    }
    function end(owner: string | undefined, ref: PageTurn) {
        const name = nameOf(owner, ref), page = pageOf(name), { current } = page;
        page.ended = Math.max(page.ended, ref.turn);
        if (current && current.turn <= page.ended) { page.current = undefined; current.left.abort(); letGo(name, current.taken); }
    }
    return {
        end,
        /** A request arrives, and ends the page's search before it unless it goes on with that same search. False when the page has already moved on. */
        begin(owner: string | undefined, ref: PageTurn, { searchId, asking = true }: { searchId?: string; asking?: boolean } = {}): boolean {
            const name = nameOf(owner, ref), page = pageOf(name), { current } = page;
            if (ref.turn <= page.ended || current && ref.turn < current.turn) return false;
            if (current?.turn === ref.turn) { if (!current.taken) current.asking = asking; return true; }
            const goesOn = searchId !== undefined && current?.taken?.searchId === searchId;
            page.current = { turn: ref.turn, asking, left: new AbortController(), taken: goesOn ? current!.taken : undefined };
            current?.left.abort();
            if (!goesOn) letGo(name, current?.taken);
            return true;
        },
        /** Still what its page wants. */
        wanted: (owner: string | undefined, ref: PageTurn) => pages.get(nameOf(owner, ref))?.current?.turn === ref.turn,
        /** Aborts once its page doesn't want it any more. */
        left(owner: string | undefined, ref: PageTurn): AbortSignal {
            const current = pages.get(nameOf(owner, ref))?.current;
            return current?.turn === ref.turn ? current.left.signal : AbortSignal.abort();
        },
        /** Accepted, waiting to be accepted, or neither. */
        state(owner: string | undefined, ref: PageTurn): "asking" | "answered" | null {
            const current = pages.get(nameOf(owner, ref))?.current;
            return current?.turn !== ref.turn ? null : current.asking ? "asking" : current.taken ? "answered" : null;
        },
        /** The search a request became. One the server hasn't seen may still be on its way, so it is ended before it can start. */
        find(owner: string | undefined, ref: PageTurn): string | null {
            const current = pages.get(nameOf(owner, ref))?.current;
            if (current?.turn === ref.turn && current.taken) return current.taken.searchId;
            end(owner, ref);
            return null;
        },
        /** This request started, joined or watches the run the search holds now. One its page has ended by then ends it again. */
        took(owner: string | undefined, ref: PageTurn | undefined, searchId: string) {
            const run = runs.position(searchId)?.run;
            if (run === undefined) return;
            const name = ref ? nameOf(owner, ref) : UNNAMED, held = holders.get(searchId);
            keep(holders, searchId, held?.run === run ? held : { at: 0, run, pages: new Set<string>() }).pages.add(name);
            if (!ref) return;
            const { current } = pageOf(name);
            if (current?.turn === ref.turn) { current.asking = false; current.taken = { searchId, run }; }
            else if (current?.taken?.searchId !== searchId) letGo(name, { searchId, run });
        },
        /** The request was turned away without a search. */
        refused(owner: string | undefined, ref: PageTurn) {
            const current = pages.get(nameOf(owner, ref))?.current;
            if (current?.turn === ref.turn) current.asking = false;
        },
        /** Stop from a page that has no id yet. */
        endUnnamed(searchId: string) {
            const held = holders.get(searchId), run = runs.position(searchId)?.run;
            if (held && held.run === run) letGo(UNNAMED, { searchId, run }); else runs.stop(searchId);
        },
    };
}
