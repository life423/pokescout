import { useEffect, useRef, type PointerEvent, type RefObject } from "react";
import { STAGES, STAGE_INDEX, type SearchStage } from "./search-stages.ts";

// The orbit engine: one comet of light that travels around an element's edge.
// CSS draws it (components/Orbit.module.css) from three registered properties:
// --orbit-angle (where the comet's tail starts), --orbit-lean (a small pull toward the
// cursor) and --orbit-alpha (how visible it is). data-orbit names the state.
// Only one element orbits at a time, and a running search owns it outright.

/** Degrees between the comet's tail and its bright head, matching the CSS gradient. */
const HEAD = 120;
const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const timers = new WeakMap<HTMLElement, number>();
let active: HTMLElement | null = null;
let searchOwnsOrbit = false;

/** Clockwise angle from the top of the element to a point, in degrees. */
function angleTo(element: HTMLElement, x: number, y: number) {
    const box = element.getBoundingClientRect();
    const radians = Math.atan2(x - (box.left + box.width / 2), (box.top + box.height / 2) - y);
    return (radians * 180 / Math.PI + 360) % 360;
}
const currentAngle = (element: HTMLElement) => parseFloat(getComputedStyle(element).getPropertyValue("--orbit-angle")) || 0;

function clear(element: HTMLElement) {
    window.clearTimeout(timers.get(element));
    delete element.dataset.orbit;
    element.style.removeProperty("--orbit-angle");
    element.style.removeProperty("--orbit-lean");
}
/** Freeze the comet where it is, then let it coast a little further while it fades. */
function coast(element: HTMLElement, extra = 50) {
    const angle = currentAngle(element);
    window.clearTimeout(timers.get(element));
    element.style.setProperty("--orbit-angle", `${angle}deg`);
    element.dataset.orbit = "coast";
    requestAnimationFrame(() => element.style.setProperty("--orbit-angle", `${angle + extra}deg`));
    timers.set(element, window.setTimeout(() => { if (element.dataset.orbit === "coast") clear(element); }, 1600));
    if (active === element) active = null;
}

/** Pointer handlers for one element: the comet is born where the cursor enters, laps once, then drifts. */
export const orbitHandlers = {
    onPointerEnter(event: PointerEvent<HTMLElement>) {
        if (searchOwnsOrbit) return;
        const element = event.currentTarget;
        if (active && active !== element && active.dataset.orbit === "on") coast(active);
        window.clearTimeout(timers.get(element));
        element.style.removeProperty("--orbit-angle");
        element.style.setProperty("--orbit-lean", "0deg");
        element.style.setProperty("--orbit-start", `${angleTo(element, event.clientX, event.clientY) - HEAD}deg`);
        // Restart the arrival lap even if a previous one is still fading out.
        delete element.dataset.orbit;
        void element.offsetWidth;
        element.dataset.orbit = "on";
        active = element;
    },
    onPointerMove(event: PointerEvent<HTMLElement>) {
        const element = event.currentTarget;
        if (element.dataset.orbit !== "on" || reducedMotion()) return;
        const head = currentAngle(element) + HEAD;
        const difference = ((angleTo(element, event.clientX, event.clientY) - head + 540) % 360) - 180;
        element.style.setProperty("--orbit-lean", `${Math.max(-35, Math.min(35, difference * 0.3))}deg`);
    },
    onPointerLeave(event: PointerEvent<HTMLElement>) {
        if (event.currentTarget.dataset.orbit === "on") coast(event.currentTarget);
    },
};

export type OrbitPhase = "idle" | "running" | "done" | "error";
/** Degrees per second for each stage: the orbit quickens as the work moves on. */
const STAGE_SPEED: Record<SearchStage, number> = { understanding: 110, searching: 140, reviewing: 190, assessing: 210, refreshing: 240, comparing: 300 };

/** Drives the search bar's orbit: circles in the stage's color while a search runs, flashes foil
 * once when it finishes with a deal, holds a still red ring after an error, and otherwise rests. */
export function useSearchOrbit(target: RefObject<HTMLElement | null>, phase: OrbitPhase, stage: SearchStage) {
    const previous = useRef<OrbitPhase>("idle");
    useEffect(() => {
        const element = target.current;
        if (!element) return;
        const was = previous.current;
        previous.current = phase;
        searchOwnsOrbit = phase === "running";
        if (phase === "running") {
            if (active && active !== element) coast(active);
            window.clearTimeout(timers.get(element));
            element.dataset.orbit = "run";
            if (reducedMotion()) return;
            let frame = 0, last = performance.now(), angle = currentAngle(element), speed = 0;
            const tick = (now: number) => {
                const goal = STAGE_SPEED[element.dataset.stage as SearchStage] ?? 150;
                speed += (goal - speed) * Math.min(1, (now - last) / 400);
                angle = (angle + speed * (now - last) / 1000) % 360;
                last = now;
                element.style.setProperty("--orbit-angle", `${angle}deg`);
                frame = requestAnimationFrame(tick);
            };
            frame = requestAnimationFrame(tick);
            return () => cancelAnimationFrame(frame);
        }
        if (phase === "done" && was === "running") {
            element.dataset.orbit = "flash";
            timers.set(element, window.setTimeout(() => { if (element.dataset.orbit === "flash") clear(element); }, 1500));
        } else if (phase === "error") {
            window.clearTimeout(timers.get(element));
            element.dataset.orbit = "error";
        } else if (element.dataset.orbit === "run") coast(element, 90);
        else if (element.dataset.orbit === "error") clear(element);
    }, [target, phase]);
    useEffect(() => {
        const element = target.current;
        if (!element) return;
        element.dataset.stage = stage;
        element.style.setProperty("--stage", STAGES[STAGE_INDEX[stage]]!.color);
    }, [target, stage]);
}
