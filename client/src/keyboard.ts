/** Puts a phone's on-screen keyboard away once a search starts, so it doesn't cover the results. With a mouse, focus stays in the box. */
export function closeKeyboard() {
    if (!window.matchMedia("(pointer: coarse)").matches) return;
    const field = document.activeElement;
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.blur();
}

const TYPED = 'textarea, input:not([type=checkbox], [type=radio], [type=range], [type=file], [type=button], [type=submit])';
/** Marks the page (data-keyboard on <html>) while a phone's on-screen keyboard is up, which no browser reports directly: a text box
 * is in use and the screen lost over a quarter of its height. A box inside [data-keyboard-top] then moves to the top of what's left, and one marked "low" only when that is very little: a phone held sideways.
 * One marked "whole" moves only as far as it takes to show all of it, so the browser's own scroll to the typed line doesn't leave its rest covered. */
export function watchKeyboard() {
    if (!window.matchMedia("(pointer: coarse)").matches) return () => {};
    const root = document.documentElement, view = window.visualViewport;
    let width = 0, tallest = 0, settling = 0;
    // While Android's keyboard slides in, the screen's height is briefly wrong and a scroll does nothing, so this asks again until it settles.
    const toTop = (field: Element | null, tries: number) => {
        if (field !== document.activeElement) return;
        const box = field?.closest<HTMLElement>("[data-keyboard-top]");
        if (box?.dataset.keyboardTop === "whole") box.scrollIntoView({ block: "nearest", behavior: "instant" });
        else if (box?.dataset.keyboardTop !== "low" || (view?.height ?? window.innerHeight) < 260) box?.scrollIntoView({ block: "start", behavior: "instant" });
        if (tries) settling = window.setTimeout(toTop, 150, field, tries - 1);
    };
    const check = () => {
        if (view && view.scale > 1.05) return;
        const height = view?.height ?? window.innerHeight;
        if (width !== window.innerWidth) { width = window.innerWidth; tallest = height; }
        tallest = Math.max(tallest, height);
        const field = document.activeElement, up = !!field?.matches(TYPED) && height < tallest * .75;
        if (up === root.hasAttribute("data-keyboard")) return;
        root.toggleAttribute("data-keyboard", up);
        clearTimeout(settling);
        if (up) toTop(field, 3);
    };
    check();
    const target = view ?? window;
    target.addEventListener("resize", check);
    document.addEventListener("focusin", check);
    document.addEventListener("focusout", check);
    return () => {
        clearTimeout(settling);
        target.removeEventListener("resize", check);
        document.removeEventListener("focusin", check);
        document.removeEventListener("focusout", check);
        root.removeAttribute("data-keyboard");
    };
}
