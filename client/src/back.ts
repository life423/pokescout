import { useEffect, useRef, type RefObject } from "react";
import type { ListedCard } from "../../shared/movers/types.ts";
import type { ValueTarget } from "../../shared/market-value.ts";
import type { PrintingOption } from "./api.ts";
import type { HistoryPlace } from "./components/history/load.ts";
import type { MoversQuery } from "./components/movers/api.ts";

// Back, in the browser and on Android. Pages (and Flip's and Movers' cards) are history entries, each knowing how
// many of ours lie behind it. Things opened over a page (a drawer, a photo, the camera) aren't: they wait in
// `layers`, and the Android app asks here first, so its Back button closes the top one before it changes page.

/** `value` and `card`: what Check value looks up on opening; `printing` is the exact one, already found. `movers`: the list Movers was showing.
 * `past`: what History was showing. `gradeView`: My grades, or a grade opened from it. `gradeArchive`: My grades was showing its archive, a step of its own. `lookedUp`: a card typed or scanned over Check value's start screen, which is one step back.
 * `top`: how far down the page was when a step was taken from it. */
export interface EntryState { depth?: number; view?: string; value?: string; card?: ListedCard; printing?: PrintingOption; target?: ValueTarget; /** Movers' search box asked, so the card's eBay sales wait for a press. */ salesLater?: boolean; movers?: MoversQuery; past?: HistoryPlace; gradeView?: "history" | "saved"; gradeArchive?: true; lookedUp?: boolean; top?: number }
const layers: { current: () => void; shown: () => boolean }[] = [];
export const entryState = (): EntryState => (window.history.state ?? {}) as EntryState;

/** A new history entry one step deeper than this one, keeping what this one says unless `change` says otherwise. */
export function pushEntry(url: string | URL, change: EntryState = {}) {
    window.history.replaceState({ ...entryState(), top: window.scrollY }, "");
    window.history.pushState({ ...entryState(), top: undefined, ...change, depth: (entryState().depth ?? 0) + 1 }, "", url);
}
/** While `open`, the Android Back button runs `onBack` instead of leaving the page. Pass `within` for something that
 * stays open on a page kept in the background (Find), so Back leaves it alone while another page is showing. */
export function useBack(open: boolean, onBack: () => void, within?: RefObject<HTMLElement | null>) {
    const latest = useRef(onBack);
    latest.current = onBack;
    useEffect(() => {
        if (!open) return;
        const layer = { current: () => latest.current(), shown: () => !within?.current || within.current.getClientRects().length > 0 };
        layers.push(layer);
        return () => { layers.splice(layers.indexOf(layer), 1); };
    }, [open, within]);
}

declare global { interface Window { __pokescoutBack?: () => boolean } }
/** Asked by the Android app (MainActivity.java). False means there is nothing to go back to here. */
window.__pokescoutBack = () => {
    const top = layers.filter(layer => layer.shown()).at(-1);
    if (top) { top.current(); return true; }
    if (!entryState().depth) return false;
    window.history.back();
    return true;
};
