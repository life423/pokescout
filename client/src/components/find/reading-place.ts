import { reducedMotion } from "../../motion.ts";
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/** The finished results come in over a few frames. After this long, or once the person touches the page, it is theirs again. */
const SETTLE_MS = 1000, TOUCHES = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

/** When a search ends its progress goes away and the results trade places. What the person was looking at, the best pick or
 * Cards to beat, stays where it is on screen, as far as the page can scroll. `pinned` is the progress that follows them down. */
export function useReadingPlace(results: RefObject<HTMLElement | null>, pinned: () => HTMLElement | null, ending: boolean) {
    const held = useRef<{ node: HTMLElement; top: number } | null>(null), holding = useRef<{ keep: () => void; stop: () => void } | null>(null);
    // Read before the change is on the page.
    if (ending && results.current && !held.current) {
        const edge = Math.max(0, pinned()?.getBoundingClientRect().bottom ?? 0);
        const node = [...results.current.querySelectorAll<HTMLElement>("li[data-key], [data-spots]")].map(node => ({ node, box: node.getBoundingClientRect() }))
            .filter(({ box }) => box.bottom > edge + 40 && box.top < innerHeight - 40).sort((a, b) => a.box.top - b.box.top)[0];
        if (node) held.current = { node: node.node, top: node.box.top };
    }
    useLayoutEffect(() => {
        const place = held.current, list = results.current;
        if (holding.current) { holding.current.keep(); return; }
        if (!ending || !place || !list) return;
        const keep = () => {
            // Cards sliding to their new places still measure as if they were in the old ones.
            for (const card of list.querySelectorAll("li[data-key]")) for (const slide of card.getAnimations()) slide.finish();
            // A new best pick takes the old one's place.
            const node = place.node.dataset.key !== undefined ? list.querySelector<HTMLElement>("li[data-key]") : place.node.isConnected ? place.node : null;
            const moved = node ? node.getBoundingClientRect().top - place.top : 0;
            if (Math.abs(moved) <= 1) return;
            window.scrollBy({ top: moved, behavior: "instant" });
            // At the top of the page there is nothing left to scroll: then it glides up into the room the progress left.
            const left = node!.getBoundingClientRect().top - place.top;
            if (left >= -1 || scrollY > 0) return;
            holding.current?.stop();
            if (!reducedMotion()) list.animate({ translate: [`0 ${-left}px`, "0 0"] }, { duration: 420, easing: "cubic-bezier(.2,.7,.2,1)" });
        };
        const sizes = new ResizeObserver(keep), stop = () => {
            sizes.disconnect(); clearTimeout(timer); held.current = holding.current = null;
            for (const touch of TOUCHES) window.removeEventListener(touch, stop, true);
        }, timer = setTimeout(stop, SETTLE_MS);
        holding.current = { keep, stop };
        for (const touch of TOUCHES) window.addEventListener(touch, stop, { capture: true, passive: true });
        keep();
        if (holding.current) for (const part of [list, ...list.children]) sizes.observe(part);
    });
    useEffect(() => () => holding.current?.stop(), []);
}
