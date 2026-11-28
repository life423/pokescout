import { useEffect, type PointerEvent, type RefObject } from "react";

// The orbit: a comet of the brand colours that travels around an element's edge.
// CSS draws it from three registered properties (see CardSearch.module.css):
// --orbit-angle (where the comet's tail starts), --orbit-lean (a small pull
// toward the cursor) and --orbit-alpha (how visible it is).

/** Degrees between the comet's tail and its bright head, matching the CSS gradient. */
const HEAD = 120;
const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const coastTimers = new WeakMap<HTMLElement, number>();

/** Clockwise angle from the top of the element to a point, in degrees. */
function angleTo(element: HTMLElement, x: number, y: number) {
    const box = element.getBoundingClientRect();
    const radians = Math.atan2(x - (box.left + box.width / 2), (box.top + box.height / 2) - y);
    return (radians * 180 / Math.PI + 360) % 360;
}
const currentAngle = (element: HTMLElement) => parseFloat(getComputedStyle(element).getPropertyValue("--orbit-angle")) || 0;

/** Pointer handlers for one element: the comet is born where the cursor enters, laps once, then drifts. */
export const orbitHandlers = {
    onPointerEnter(event: PointerEvent<HTMLElement>) {
        const element = event.currentTarget;
        window.clearTimeout(coastTimers.get(element));
        element.style.removeProperty("--orbit-angle");
        element.style.setProperty("--orbit-lean", "0deg");
        element.style.setProperty("--orbit-start", `${angleTo(element, event.clientX, event.clientY) - HEAD}deg`);
        // Restart the arrival lap even if a previous one is still fading out.
        delete element.dataset.orbit;
        void element.offsetWidth;
        element.dataset.orbit = "on";
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
        const element = event.currentTarget;
        if (element.dataset.orbit !== "on" || reducedMotion()) return;
        const head = currentAngle(element) + HEAD;
        const difference = ((angleTo(element, event.clientX, event.clientY) - head + 540) % 360) - 180;
        element.style.setProperty("--orbit-lean", `${Math.max(-35, Math.min(35, difference * 0.3))}deg`);
    },
    onPointerLeave(event: PointerEvent<HTMLElement>) {
        const element = event.currentTarget;
        if (element.dataset.orbit !== "on") return;
        // Freeze the comet where it is, then let it coast a little further while it fades.
        const angle = currentAngle(element);
        element.style.setProperty("--orbit-angle", `${angle}deg`);
        element.dataset.orbit = "coast";
        requestAnimationFrame(() => element.style.setProperty("--orbit-angle", `${angle + 50}deg`));
        coastTimers.set(element, window.setTimeout(() => {
            if (element.dataset.orbit !== "coast") return;
            delete element.dataset.orbit;
            element.style.removeProperty("--orbit-angle");
            element.style.removeProperty("--orbit-lean");
        }, 1600));
    },
};

/** Degrees per second for each stage of a search: the orbit quickens as the work moves on. */
const STAGE_SPEED: Record<string, number> = { understanding: 110, searching: 140, reviewing: 190, assessing: 210, refreshing: 240, comparing: 300 };

/** Circles the search bar while a search runs, then slows to a stop and fades when results land. */
export function useSearchOrbit(target: RefObject<HTMLElement | null>, busy: boolean, stage: string) {
    useEffect(() => {
        const element = target.current;
        if (!element) return;
        if (!busy) return;
        window.clearTimeout(coastTimers.get(element));
        element.dataset.orbit = "on";
        const settle = () => {
            element.dataset.orbit = "coast";
            coastTimers.set(element, window.setTimeout(() => { if (element.dataset.orbit === "coast") delete element.dataset.orbit; }, 1600));
        };
        if (reducedMotion()) return settle;
        let frame = 0, last = performance.now(), angle = currentAngle(element), speed = 0;
        const tick = (now: number) => {
            const goal = STAGE_SPEED[element.dataset.stage ?? ""] ?? 150;
            speed += (goal - speed) * Math.min(1, (now - last) / 400);
            angle = (angle + speed * (now - last) / 1000) % 360;
            last = now;
            element.style.setProperty("--orbit-angle", `${angle}deg`);
            frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        return () => {
            cancelAnimationFrame(frame);
            // Coast to a stop: one last eased quarter turn while it fades.
            settle();
            requestAnimationFrame(() => element.style.setProperty("--orbit-angle", `${angle + 90}deg`));
        };
    }, [target, busy]);
    useEffect(() => { if (target.current) target.current.dataset.stage = stage; }, [target, stage]);
}
