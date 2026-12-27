import { useEffect, type RefObject } from "react";

/** Keeps what is on screen where it is while a block above it folds away. Without this the page moves up under the finger that caused it.
 * The browser does it by itself only when that block is out of view. */
export function useHeldPlace(block: RefObject<HTMLElement | null>) {
    useEffect(() => {
        const element = block.current!;
        let height = element.offsetHeight, place = window.scrollY;
        const scrolled = () => { place = window.scrollY; };
        // Runs before the change is painted. A page that got shorter may have moved already, so this counts from where it was.
        const observer = new ResizeObserver(() => {
            const lost = height - element.offsetHeight;
            height -= lost;
            if (lost > 0 && place > 0) { window.scrollTo({ top: Math.max(0, place - lost), behavior: "instant" }); scrolled(); }
        });
        observer.observe(element);
        window.addEventListener("scroll", scrolled, { passive: true });
        return () => { observer.disconnect(); window.removeEventListener("scroll", scrolled); };
    }, []);
}
