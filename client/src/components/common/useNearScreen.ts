import { useEffect, useRef } from "react";

/** Runs `start` once the element is near the screen. Its signal ends when `key` changes or the element goes; a null key waits. */
export function useNearScreen<T extends Element>(key: string | null, start: (key: string, signal: AbortSignal) => void) {
    const element = useRef<T>(null), run = useRef(start);
    useEffect(() => { run.current = start; });
    useEffect(() => {
        if (key === null || !element.current) return;
        const controller = new AbortController();
        const observer = new IntersectionObserver(entries => {
            if (!entries.some(entry => entry.isIntersecting)) return;
            observer.disconnect();
            run.current(key, controller.signal);
        }, { rootMargin: "300px" });
        observer.observe(element.current);
        return () => { observer.disconnect(); controller.abort(); };
    }, [key]);
    return element;
}
