import { useSyncExternalStore } from "react";

/** The width below which the app lays itself out for a phone. The style sheets use the same number. */
const PHONE = "(max-width: 40rem)";
const watch = (changed: () => void) => { const query = matchMedia(PHONE); query.addEventListener("change", changed); return () => query.removeEventListener("change", changed); };

/** True on a phone-sized screen, and again after a turn or a resize. */
export const usePhone = () => useSyncExternalStore(watch, () => matchMedia(PHONE).matches, () => false);
