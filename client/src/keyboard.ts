/** Puts a phone's on-screen keyboard away once a search starts, so it doesn't cover the results. With a mouse, focus stays in the box. */
export function closeKeyboard() {
    if (!window.matchMedia("(pointer: coarse)").matches) return;
    const field = document.activeElement;
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.blur();
}

const TYPED = 'textarea, input:not([type=checkbox], [type=radio], [type=range], [type=file], [type=button], [type=submit])';
/** Marks the page (data-keyboard on <html>) while a phone's on-screen keyboard is up, which no browser reports directly: a text box
 * is in use and the screen lost over a quarter of its height. A box inside [data-keyboard-top] then moves to the top of what's left. */
export function watchKeyboard() {
    if (!window.matchMedia("(pointer: coarse)").matches) return () => {};
    const root = document.documentElement, view = window.visualViewport;
    let width = 0, tallest = 0;
    const check = () => {
        if (view && view.scale > 1.05) return;
        const height = view?.height ?? window.innerHeight;
        if (width !== window.innerWidth) { width = window.innerWidth; tallest = height; }
        tallest = Math.max(tallest, height);
        const field = document.activeElement, up = !!field?.matches(TYPED) && height < tallest * .75;
        if (up === root.hasAttribute("data-keyboard")) return;
        root.toggleAttribute("data-keyboard", up);
        if (up) field?.closest("[data-keyboard-top]")?.scrollIntoView({ block: "start" });
    };
    check();
    const target = view ?? window;
    target.addEventListener("resize", check);
    document.addEventListener("focusin", check);
    document.addEventListener("focusout", check);
    return () => {
        target.removeEventListener("resize", check);
        document.removeEventListener("focusin", check);
        document.removeEventListener("focusout", check);
        root.removeAttribute("data-keyboard");
    };
}
