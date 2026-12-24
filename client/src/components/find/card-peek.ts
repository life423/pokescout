import { useEffect, useState } from "react";
import type { CardPeek } from "../../../../shared/card-peek.ts";
import { request } from "../../api";

const PAUSE = 250, KEEP = 60;
const answers = new Map<string, CardPeek | null>();

/** The card named in the search box, once its name and its number or set are known. `full` also settles which edition
 * each photo shows; `settled` says that answer is in, so a missing picture is missing and not just on its way. */
export function useCardPeek(wanted: { name: string; set: string; number: string } | null, full: boolean): { card: CardPeek | null; settled: boolean } {
    const query = wanted && wanted.name.length > 1 && (wanted.set || wanted.number) ? new URLSearchParams(wanted).toString() : "";
    const [, redraw] = useState(0);
    const has = (key: string) => Boolean(query) && answers.has(key);
    const need = !query || has(`${query}&full=1`) || !full && has(query) ? "" : full ? `${query}&full=1` : query;
    useEffect(() => {
        if (!need) return;
        const leaving = new AbortController();
        const timer = window.setTimeout(() => {
            request<{ card?: CardPeek | null }>(`/api/card-search/peek?${need}`, { signal: leaving.signal }).then(answer => {
                if (answers.size >= KEEP) answers.delete(answers.keys().next().value!);
                answers.set(need, answer?.card?.photos ? answer.card : null);
                redraw(count => count + 1);
            }, () => { /* The choices keep their outlines. */ });
        }, full ? 0 : PAUSE);
        return () => { window.clearTimeout(timer); leaving.abort(); };
    }, [need, full]);
    // Only the fuller answer looks in every catalog. While typing, or when it comes back empty, a missing picture proves nothing.
    const fuller = query ? answers.get(`${query}&full=1`) : null, card = query ? fuller ?? answers.get(query) ?? null : null;
    return { card, settled: Boolean(fuller) };
}
