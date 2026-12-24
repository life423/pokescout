import { useEffect, useState } from "react";
import type { CardPrinting } from "../../shared/card-sets.ts";
import { request } from "./api";

/** A set or a card's name that fits what has been typed so far. */
export interface Suggestion { kind: "set" | "card"; name: string; detail: string; images: string[] }

const PAUSE = 150, KEEP = 80, answers = new Map<string, unknown>();
function useAnswer<T>(path: string): { answer: T | null; loading: boolean } {
    const [failed, setFailed] = useState(""), [, redraw] = useState(0), need = path && !answers.has(path) ? path : "";
    useEffect(() => {
        if (!need) return;
        setFailed("");
        const leaving = new AbortController(), timer = window.setTimeout(() => {
            request<T>(need, { signal: leaving.signal }).then(answer => {
                if (answers.size >= KEEP) answers.delete(answers.keys().next().value!);
                answers.set(need, answer);
                redraw(count => count + 1);
            }, () => { if (!leaving.signal.aborted) setFailed(need); });
        }, PAUSE);
        return () => { window.clearTimeout(timer); leaving.abort(); };
    }, [need]);
    return { answer: path ? answers.get(path) as T ?? null : null, loading: Boolean(need) && failed !== need };
}
export function useSuggestions(typed: string): Suggestion[] {
    return useAnswer<{ suggestions?: Suggestion[] }>(typed.length > 1 ? `/api/card-search/suggest?${new URLSearchParams({ q: typed.toLowerCase() })}` : "").answer?.suggestions ?? [];
}
/** A set's cards, the most valuable first. */
export function useSetCards(set: string): { cards: CardPrinting[]; loading: boolean } {
    const { answer, loading } = useAnswer<{ cards?: CardPrinting[] }>(set ? `/api/card-search/set-cards?${new URLSearchParams({ set: set.toLowerCase() })}` : "");
    return { cards: answer?.cards ?? [], loading };
}
