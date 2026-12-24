import { useEffect, useState } from "react";
import { setPicks, shownPicks, type CardPrinting, type SetPick } from "../../../../shared/card-sets.ts";
import { request } from "../../api";

const PAUSE = 300, KEEP = 60, NONE: SetPick[] = [];
const answers = new Map<string, SetPick[]>(), pictured = new Set<string>();

/** Every set the named card is in. Once its choices are `open`, pictures the first catalog lacks are looked for in the second. `loading` is true until the answer, or the failure, is in. */
export function useCardSets(name: string, open: boolean): { picks: SetPick[]; loading: boolean } {
    const wanted = name.length > 2 && name.length <= 120 ? name.toLowerCase() : "";
    const [failed, setFailed] = useState("");
    const [, redraw] = useState(0);
    const need = wanted && !answers.has(wanted) ? wanted : "";
    useEffect(() => {
        if (!need) return;
        setFailed("");
        const leaving = new AbortController();
        const timer = window.setTimeout(() => {
            request<{ cards?: CardPrinting[] }>(`/api/card-search/sets?${new URLSearchParams({ name: need })}`, { signal: leaving.signal }).then(answer => {
                // An empty answer can be a lookup that failed, so it isn't kept.
                if (!Array.isArray(answer?.cards) || !answer.cards.length) { setFailed(need); return; }
                if (answers.size >= KEEP) answers.delete(answers.keys().next().value!);
                answers.set(need, setPicks(answer.cards));
                redraw(count => count + 1);
            }, () => { if (!leaving.signal.aborted) setFailed(need); });
        }, PAUSE);
        return () => { window.clearTimeout(timer); leaving.abort(); };
    }, [need]);
    const picks = answers.get(wanted) ?? NONE;
    const bare = open && !pictured.has(wanted) && shownPicks(picks).some(pick => !pick.image) ? wanted : "";
    useEffect(() => {
        if (!bare) return;
        const leaving = new AbortController();
        request<{ pictures?: Record<string, string | null> }>(`/api/card-search/sets/pictures?${new URLSearchParams({ name: bare })}`, { signal: leaving.signal }).then(({ pictures = {} }) => {
            pictured.add(bare);
            answers.set(bare, setPicks(picks.flatMap(pick => pick.cards).map(card => pictures[card.id] === undefined ? card : { ...card, ...(pictures[card.id] ? { image: pictures[card.id]! } : { missing: true }) })));
            redraw(count => count + 1);
        }, () => { /* The cards stay face down. */ });
        return () => leaving.abort();
    }, [bare]);
    return { picks, loading: Boolean(need) && failed !== need };
}
