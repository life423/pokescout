import { useEffect, useState } from "react";
import type { CardPrinting } from "../../shared/card-sets.ts";
import { request } from "./api";
import { setPicks, type SetPick } from "./set-picks.ts";

const PAUSE = 300, KEEP = 60, NONE: SetPick[] = [];
const answers = new Map<string, SetPick[]>();

/** Every set the named card is in. `loading` is true until the answer, or the failure, is in. */
export function useCardSets(name: string): { picks: SetPick[]; loading: boolean } {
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
    return { picks: answers.get(wanted) ?? NONE, loading: Boolean(need) && failed !== need };
}
