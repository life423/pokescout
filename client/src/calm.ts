const TOUCHES = ["pointermove", "pointerdown", "wheel", "touchmove", "scroll", "keydown"] as const;

/** Waits until nobody has touched the page for a moment, so a change of layout can't move what they're about to tap. It gives up waiting after `most`. */
export function calm(signal: AbortSignal, quiet = 900, most = 6_000): Promise<void> {
    return new Promise(resolve => {
        const listening = new AbortController(), done = () => { clearTimeout(still); clearTimeout(late); listening.abort(); resolve(); };
        let still = setTimeout(done, quiet);
        const late = setTimeout(done, most);
        for (const touch of TOUCHES) window.addEventListener(touch, () => { clearTimeout(still); still = setTimeout(done, quiet); }, { capture: true, passive: true, signal: listening.signal });
        signal.addEventListener("abort", done, { once: true, signal: listening.signal });
    });
}
