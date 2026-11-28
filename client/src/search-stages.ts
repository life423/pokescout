import { useEffect, useRef, useState } from "react";

// The five stages of a search, shared by the search button and the progress bar so they
// always agree. Each stage has one colour, from the cool half of the palette; amber and
// red stay out because they mean "watch" and "pass" in this app.
export type SearchStage = "understanding" | "searching" | "reviewing" | "assessing" | "refreshing" | "comparing";
export const STAGES = [
    { label: "Find card", busyLabel: "Finding your card", color: "#5eead4" },
    { label: "Search eBay", busyLabel: "Searching eBay", color: "#67e8f9" },
    { label: "Confirm cards", busyLabel: "Confirming cards", color: "#c4b5fd" },
    { label: "Check condition", busyLabel: "Checking condition", color: "#8b5cf6" },
    { label: "Pick deals", busyLabel: "Picking your deals", color: "#4ade80" },
] as const;
export const STAGE_INDEX: Record<SearchStage, number> = { understanding: 0, searching: 1, reviewing: 2, assessing: 3, refreshing: 4, comparing: 4 };

// Where each stage sits on the overall bar. Early stages are short and the end is
// reserved for the finish, so progress reads slow-to-fast and is never "almost done" early.
const SPANS: Array<[number, number]> = [[0, .05], [.05, .14], [.14, .42], [.42, .86], [.86, .95]];

/** Overall progress, 0 to 1, that only moves forward, never freezes and only fills
 * completely when the search is actually done. */
export function useSearchProgress(busy: boolean, stage: SearchStage, work: { planned: number; identified: number; matched: number; assessed: number }) {
    const [shown, setShown] = useState(0);
    const target = useRef(0), value = useRef(0), stageRef = useRef(stage);
    stageRef.current = stage;
    const index = STAGE_INDEX[stage], [start, end] = SPANS[index]!;
    const toConfirm = Math.max(work.planned, work.identified, 1);
    const within = index === 2 ? work.identified / toConfirm
        : index === 3 ? Math.min(1, work.assessed / Math.max(work.matched, 1)) * .8 + Math.min(1, work.identified / toConfirm) * .2 : 0;
    target.current = busy ? start + (end - start) * Math.min(1, within) : value.current;
    useEffect(() => {
        if (!busy) return;
        value.current = 0; setShown(0);
        let frame = 0, last = performance.now();
        const tick = (now: number) => {
            const seconds = Math.min(.1, (now - last) / 1000); last = now;
            const ceiling = SPANS[STAGE_INDEX[stageRef.current]]![1] - .005;
            // Ease toward real progress; when there is none to show, creep so the bar never looks stuck.
            const next = Math.max(value.current + (target.current - value.current) * Math.min(1, seconds * 3), Math.min(ceiling, value.current + seconds * .004));
            value.current = Math.max(value.current, Math.min(next, ceiling));
            setShown(value.current);
            frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, [busy]);
    return shown;
}
