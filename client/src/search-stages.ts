import { useEffect, useRef, useState } from "react";

// Labels and position distinguish search stages. Their colors walk the foil spectrum and land on
// the deal color: cool while the search starts, warmer as the answer gets close.
export type SearchStage = "understanding" | "searching" | "reviewing" | "assessing" | "refreshing" | "comparing";
export const STAGES = [
    { label: "Find card", busyLabel: "Finding your card", color: "var(--stage-find)" },
    { label: "Search eBay", busyLabel: "Searching eBay", color: "var(--stage-search)" },
    { label: "Confirm cards", busyLabel: "Confirming cards", color: "var(--stage-confirm)" },
    { label: "Check condition", busyLabel: "Checking condition", color: "var(--stage-condition)" },
    { label: "Pick deals", busyLabel: "Picking your deals", color: "var(--stage-pick)" },
] as const;
export const STAGE_INDEX: Record<SearchStage, number> = { understanding: 0, searching: 1, reviewing: 2, assessing: 3, refreshing: 4, comparing: 4 };

// Where each stage sits on the overall bar. Early stages are short and the end is
// reserved for the finish, so progress reads slow-to-fast and is never "almost done" early.
const SPANS: Array<[number, number]> = [[0, .05], [.05, .14], [.14, .42], [.42, .86], [.86, .95]];

/** Overall progress, 0 to 1, that only moves forward, never freezes and only fills
 * completely when the search is actually done. */
export function useSearchProgress(busy: boolean, stage: SearchStage, work: { planned: number; identified: number; matched: number; assessed: number }, graded = false) {
    const [shown, setShown] = useState(0);
    const target = useRef(0), value = useRef(0), stageRef = useRef(stage);
    stageRef.current = stage;
    const index = STAGE_INDEX[stage], start = SPANS[index]![0];
    // Label verification replaces both raw photo steps.
    const end = SPANS[graded && index === 2 ? 3 : index]![1];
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
            const step = STAGE_INDEX[stageRef.current];
            const ceiling = SPANS[graded && step === 2 ? 3 : step]![1] - .005;
            // Ease toward real progress; when there is none to show, creep so the bar never looks stuck.
            const next = Math.max(value.current + (target.current - value.current) * Math.min(1, seconds * 3), Math.min(ceiling, value.current + seconds * .004));
            value.current = Math.max(value.current, Math.min(next, ceiling));
            setShown(value.current);
            frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, [busy, graded]);
    return shown;
}
