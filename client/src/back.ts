import { useEffect, useRef } from "react";

// Back, in the browser and on Android. Pages (and Flip's and Movers' cards) are history entries, each knowing how
// many of ours lie behind it. Things opened over a page (a drawer, a photo, the camera) aren't: they wait in
// `layers`, and the Android app asks here first, so its Back button closes the top one before it changes page.

export interface EntryState { depth?: number; view?: string; value?: string }
const layers: { current: () => void }[] = [];
export const entryState = (): EntryState => (window.history.state ?? {}) as EntryState;

/** A new history entry one step deeper than this one, keeping what this one says unless `change` says otherwise. */
export function pushEntry(url: string | URL, change: EntryState = {}) {
    window.history.pushState({ ...entryState(), ...change, depth: (entryState().depth ?? 0) + 1 }, "", url);
}
/** While `open`, the Android Back button runs `onBack` instead of leaving the page. */
export function useBack(open: boolean, onBack: () => void) {
    const latest = useRef(onBack);
    latest.current = onBack;
    useEffect(() => {
        if (!open) return;
        const layer = { current: () => latest.current() };
        layers.push(layer);
        return () => { layers.splice(layers.indexOf(layer), 1); };
    }, [open]);
}

declare global { interface Window { __pokescoutBack?: () => boolean } }
/** Asked by the Android app (MainActivity.java). False means there is nothing to go back to here. */
window.__pokescoutBack = () => {
    const top = layers.at(-1);
    if (top) { top.current(); return true; }
    if (!entryState().depth) return false;
    window.history.back();
    return true;
};
