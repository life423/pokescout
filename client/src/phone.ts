import { useSyncExternalStore } from "react";

/** The width below which the app lays itself out for a phone. The style sheets use the same number. */
const PHONE = "(max-width: 40rem)";
/** The width from which every page fits in the top bar, so the menu goes away. App.module.css uses the same number. */
const WIDE = "(min-width: 80rem)";
/** The width from which "Recent cards" fits in the top bar beside the tabs; below it the menu has it. App.module.css tightens the tabs with the same number. */
const RECENT = "(min-width: 50rem)";
const screenHook = (width: string) => {
    const watch = (changed: () => void) => { const query = matchMedia(width); query.addEventListener("change", changed); return () => query.removeEventListener("change", changed); };
    return () => useSyncExternalStore(watch, () => matchMedia(width).matches, () => false);
};

/** True on a phone-sized screen, and again after a turn or a resize. */
export const usePhone = screenHook(PHONE);
/** True when "Recent cards" is in the top bar. */
export const useRecentInBar = screenHook(RECENT);
/** True when the top bar has room for every page. */
export const useWide = screenHook(WIDE);
