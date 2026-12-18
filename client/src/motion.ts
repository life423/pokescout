import { useEffect, useRef, useState } from "react";

/** True when the person asked the system for less motion. Read at the moment of animating, so a change applies immediately. */
export const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A number that rolls to its new value instead of jumping; it jumps when motion is reduced. */
export function useRolling(value: number, duration = 450) {
    const [shown, setShown] = useState(value);
    const from = useRef(value);
    useEffect(() => {
        const start = performance.now(), origin = from.current;
        if (origin === value || reducedMotion()) { from.current = value; setShown(value); return; }
        let frame = 0;
        const tick = (now: number) => {
            const t = Math.min(1, (now - start) / duration), eased = 1 - (1 - t) ** 3;
            const next = origin + (value - origin) * eased;
            from.current = next; setShown(next);
            if (t < 1) frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, [value, duration]);
    return shown;
}

/** A step counter that ticks every interval while running; it holds still when motion is reduced. */
export function useTicker(running: boolean, interval: number) {
    const [tick, setTick] = useState(0);
    useEffect(() => {
        if (!running || reducedMotion()) return;
        const timer = setInterval(() => setTick(value => value + 1), interval);
        return () => clearInterval(timer);
    }, [running, interval]);
    return tick;
}
