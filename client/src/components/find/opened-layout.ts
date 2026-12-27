import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";

/** The questions and the findings stand under the price, beside the photos, or go below everything at full width. */
const SIDES = ["", "ask", "findings", "findings ask"] as const;
/** Photos this much shorter than the words beside them get the whole width instead. */
const SHORT_BY = 96;
/** With nothing left to stand beside it, a tall photo gives up to this much of its height so the columns end together. */
const TALL_BY = 120, KEEPS = .7;
/** As tall as the screen allows; a little less when the photos stand above everything else. */
const FULL_HEIGHT = "min(845px, 100svh - 13rem)", ABOVE_HEIGHT = "min(560px, 100svh - 13rem)";

/** Where the parts of an opened listing go, so neither column ends long before the other. Seller photos come in every shape,
 * so it is measured: the arrangement whose columns end closest together wins. The stylesheet reads it from `data-fit` and
 * `data-side` on the layout. Returns whether the questions come before the findings, so both are reached in the order they are seen. */
export function useOpenedLayout(card: RefObject<HTMLElement | null>, layout: RefObject<HTMLElement | null>, open: boolean) {
    const [askFirst, setAskFirst] = useState(false);
    // Whether the photos stand above is settled by the first ones shown. Going through the others doesn't turn the page around.
    const settled = useRef<{ width: number; above: boolean } | null>(null);
    /** A change came while a question was being typed or answered. It is looked at again after that. */
    const waiting = useRef(false), typing = useRef<HTMLElement | null>(null);
    const fit = useCallback(() => {
        const element = layout.current;
        if (!element || !card.current) return;
        const part = (name: string) => element.querySelector<HTMLElement>(`[data-part="${name}"]`);
        const photos = part("photos"), ask = part("ask"), width = card.current.offsetWidth;
        if (!photos) return;
        // A question being typed or answered stays where it is, unless the card itself got another width.
        const asking = ask?.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
        waiting.current = Boolean(asking || ask?.querySelector('[aria-busy="true"]')) && settled.current?.width === width;
        if (waiting.current) return;
        typing.current = asking;
        // A narrow card is one column, in the order it is written.
        if (getComputedStyle(element).gridTemplateColumns.split(" ").length < 2) {
            settled.current = { width, above: false };
            delete element.dataset.fit;
            delete element.dataset.side;
            photos.style.removeProperty("--photo-height");
            setAskFirst(false);
            return;
        }
        /** How far down the listing a part ends. One that isn't there ends at the top. */
        const end = (node: HTMLElement | null) => node ? node.getBoundingClientRect().bottom - element.getBoundingClientRect().top : 0;
        const first = photos.querySelector("[data-first-photo]") !== null;
        if (settled.current?.width !== width) settled.current = null;
        /** How far the two columns end from each other, the left one minus the right one. */
        const gap = (above: boolean, side: string) => {
            element.dataset.fit = above ? "above" : "beside";
            element.dataset.side = side;
            photos.style.setProperty("--photo-height", above ? ABOVE_HEIGHT : FULL_HEIGHT);
            const right = Math.max(end(part("price")) * +!above, end(part("facts")), ...side.split(" ").filter(Boolean).map(name => end(part(name))));
            return (above ? end(part("price")) : end(photos)) - right;
        };
        const above = first || !settled.current ? gap(false, "") < -SHORT_BY : settled.current.above;
        settled.current = { width, above };
        const choices = SIDES.filter(side => side.split(" ").every(name => !name || part(name)));
        const best = choices.map(side => ({ side, off: Math.abs(gap(above, side)) })).sort((a, b) => a.off - b.off)[0]!.side;
        const extra = gap(above, best), tall = Math.max(0, ...[...photos.querySelectorAll<HTMLElement>("figure > div")].map(photo => photo.offsetHeight));
        if (!above && extra > TALL_BY && tall) photos.style.setProperty("--photo-height", `${Math.round(Math.max(tall * KEEPS, tall - extra))}px`);
        setAskFirst(best === "ask");
    }, []);
    useLayoutEffect(() => {
        if (!open || !card.current || !layout.current) return;
        fit();
        // Photos arrive one by one, and each brings its own height.
        const sizes = new ResizeObserver(fit), photos = layout.current.querySelector('[data-part="photos"]');
        // Not while a click is on its way to what it was aimed at.
        let later: ReturnType<typeof setTimeout>;
        const again = () => { clearTimeout(later); later = setTimeout(fit, 300); }, left = () => { if (waiting.current) again(); };
        const element = layout.current, answers = new ResizeObserver(again), ask = element.querySelector('[data-part="ask"]');
        element.addEventListener("focusout", left);
        // A long answer makes the questions taller.
        if (ask) answers.observe(ask);
        // Its height changes all the while it opens; only another width is news.
        const widths = new ResizeObserver(() => { if (card.current && card.current.offsetWidth !== settled.current?.width) fit(); });
        widths.observe(card.current);
        if (photos) sizes.observe(photos);
        return () => { sizes.disconnect(); widths.disconnect(); answers.disconnect(); clearTimeout(later); element.removeEventListener("focusout", left); settled.current = null; };
    }, [open]);
    // Trading places takes the keyboard out of a box that is being typed in.
    useLayoutEffect(() => {
        if (typing.current?.isConnected && document.activeElement !== typing.current) typing.current.focus({ preventScroll: true });
        typing.current = null;
    }, [askFirst]);
    return askFirst;
}
