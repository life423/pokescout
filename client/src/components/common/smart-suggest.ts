import { useEffect, useId, useState, type KeyboardEvent } from "react";
import { suggestCards } from "../../../../shared/card-text.ts";
import type { SetCardsAnswer, SuggestAnswer, Suggestion } from "../../../../shared/suggestions.ts";
import { request } from "../../api";

const PAUSE = 150, KEEP = 80, answers = new Map<string, unknown>();
/** One small lookup for a search box, kept while the page is open. An answer still missing something is shown but asked for again next time. */
function useAnswer<T extends { partial?: boolean }>(path: string): { answer: T | null; loading: boolean; failed: boolean } {
    const [latest, setLatest] = useState<{ path: string; answer: T | null } | null>(null);
    const kept = path ? answers.get(path) as T | undefined : undefined, need = path && !kept ? path : "";
    useEffect(() => {
        if (!need) return;
        const leaving = new AbortController(), timer = window.setTimeout(() => {
            request<T>(need, { signal: leaving.signal }).then(answer => {
                if (!answer.partial) {
                    if (answers.size >= KEEP) answers.delete(answers.keys().next().value!);
                    answers.set(need, answer);
                }
                setLatest({ path: need, answer });
            }, () => { if (!leaving.signal.aborted) setLatest({ path: need, answer: null }); });
        }, PAUSE);
        return () => { window.clearTimeout(timer); leaving.abort(); };
    }, [need]);
    const here = latest?.path === path ? latest : null;
    return { answer: kept ?? here?.answer ?? null, loading: Boolean(need) && !here, failed: Boolean(here && !here.answer) };
}

/** Whether a box is being typed in, and which of its suggestions the arrow keys are on. */
export function useSuggesting() {
    const id = useId(), [typing, setTyping] = useState(false), [active, setActive] = useState(-1);
    const turn = (on: boolean) => { setTyping(on); setActive(-1); };
    return { id, typing, active, start: () => turn(true), stop: () => turn(false),
        /** For the box, while the list shows. */
        list: { id, ...(active >= 0 && { active: `${id}-${active}` }) },
        /** The arrows move through the list and Escape puts it away. True when the key was for the list. */
        onKey(event: KeyboardEvent, count: number): boolean {
            const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
            if (!count || event.nativeEvent.isComposing || !step && event.key !== "Escape") return false;
            event.preventDefault();
            if (step) setActive(current => current < 0 ? step > 0 ? 0 : count - 1 : (current + step + count) % count); else turn(false);
            return true;
        } };
}

const NONE: Suggestion[] = [];
/** Sets and cards that finish what is typed. Without the server, the names the page already knows still come. */
export function useSuggestions(typed: string, signedOut = false): Suggestion[] {
    const wanted = typed.length > 1 && typed.length <= 80 ? typed.toLowerCase() : "";
    const { answer, failed } = useAnswer<SuggestAnswer>(wanted && !signedOut ? `/api/card-search/suggest?${new URLSearchParams({ q: wanted })}` : "");
    // The last answer stays up until the next one is in, as long as it still fits.
    const [last, setLast] = useState(NONE);
    const list = Array.isArray(answer?.suggestions) ? answer.suggestions : null;
    useEffect(() => { if (list) setLast(list); }, [list]);
    if (!wanted) return NONE;
    if (signedOut || failed || answer && !list) return suggestCards(typed, [], 5).map(({ label, detail, value }) => ({ kind: "card", name: label, detail: detail ?? "", value, images: [] }));
    return list ?? last.filter(item => ` ${item.value.toLowerCase()}`.includes(` ${wanted}`));
}
/** A set's cards. Once they are `open`, the most valuable come first. */
export function useSetCards(set: string, open: boolean) {
    const path = (priced: boolean) => set ? `/api/card-search/set-cards?${new URLSearchParams({ set: set.toLowerCase(), ...(priced && { priced: "1" }) })}` : "";
    const plain = useAnswer<SetCardsAnswer>(path(false)), priced = useAnswer<SetCardsAnswer>(open ? path(true) : "");
    const cards = priced.answer?.cards?.length ? priced.answer.cards : plain.answer?.cards ?? [];
    // The choices wait for their order, so a card never moves out from under a finger.
    return { cards, choices: priced.loading ? [] : cards, loading: open && priced.loading || plain.loading };
}
