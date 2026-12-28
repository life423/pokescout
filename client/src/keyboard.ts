/** Puts a phone's on-screen keyboard away once a search starts, so it doesn't cover the results. With a mouse, focus stays in the box. */
export function closeKeyboard() {
    if (!window.matchMedia("(pointer: coarse)").matches) return;
    const field = document.activeElement;
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.blur();
}

const TYPED = 'textarea, input:not([type=checkbox], [type=radio], [type=range], [type=file], [type=button], [type=submit])';
/** Scrolls what holds `box` just far enough to show all of it. While a keyboard lies over the page, scrollIntoView takes a covered box for one in view. */
export function showWhole(box: HTMLElement, behavior: ScrollBehavior = "instant") {
    if (!document.documentElement.hasAttribute("data-keyboard")) { box.scrollIntoView({ behavior, block: "nearest" }); return; }
    const view = window.visualViewport;
    let panel = box.parentElement;
    while (panel && !(panel.scrollHeight > panel.clientHeight && /auto|scroll/.test(getComputedStyle(panel).overflowY))) panel = panel.parentElement;
    const bottom = view ? view.offsetTop + view.height : window.innerHeight, rect = box.getBoundingClientRect();
    const above = rect.top - Math.max(view?.offsetTop ?? 0, panel?.getBoundingClientRect().top ?? 0);
    const below = rect.bottom + parseFloat(getComputedStyle(box).scrollMarginBottom) - bottom;
    // Never so far that its top goes out of sight. A top the browser's own scroll to the typed line carried off comes back,
    // but only as far as leaves the box's bottom above the keyboard: one too tall for the space stays where the typing is.
    const by = above < 0 ? Math.min(0, Math.max(above, below)) : Math.max(0, Math.min(below, above));
    if (by) (panel ?? window).scrollBy({ top: by, behavior });
}

/** Marks the page (data-keyboard on <html>) while a phone's on-screen keyboard is up, which no browser reports directly: a text box
 * is in use and the screen lost over a quarter of its height. A box inside [data-keyboard-top] then moves to the top of what's left, and one marked "low" only when that is very little: a phone held sideways.
 * One marked "whole" moves only as far as it takes to show all of it, so the browser's own scroll to the typed line doesn't leave its rest covered.
 * --keyboard-covers is how much of the page the keyboard lies over (none where it shrinks the page instead), for a scrolling panel to leave that much room. */
export function watchKeyboard() {
    if (!window.matchMedia("(pointer: coarse)").matches) return () => {};
    const root = document.documentElement, view = window.visualViewport;
    let width = 0, tallest = 0, shown = 0, settling = 0;
    // Set once they drag or wheel the page: from then on it is theirs, until they are back at a box.
    let moved = false;
    // While Android's keyboard slides in, the screen's height is briefly wrong and a scroll does nothing, so this asks again until it settles.
    const toTop = (field: Element | null, tries: number) => {
        if (moved || field !== document.activeElement) return;
        const box = field?.closest<HTMLElement>("[data-keyboard-top]");
        if (box?.dataset.keyboardTop === "whole") showWhole(box);
        else if (box?.dataset.keyboardTop !== "low" || (view?.height ?? window.innerHeight) < 260) box?.scrollIntoView({ block: "start", behavior: "instant" });
        if (tries) settling = window.setTimeout(toTop, 150, field, tries - 1);
    };
    const check = () => {
        if (view && view.scale > 1.05) return;
        const height = view?.height ?? window.innerHeight;
        if (width !== window.innerWidth) { width = window.innerWidth; tallest = height; }
        tallest = Math.max(tallest, height);
        const field = document.activeElement, up = !!field?.matches(TYPED) && height < tallest * .75;
        // A keyboard can still grow once it is up (a suggestion row), and cover a box that has to show whole.
        const grew = up && height < shown && !!field?.closest('[data-keyboard-top="whole"]');
        shown = height;
        // By the screen's height alone: taking the room away as a box loses focus would move what is being tapped.
        const covering = height < tallest * .75;
        root.style.setProperty("--keyboard-covers", `${covering ? Math.max(0, window.innerHeight - height) : 0}px`);
        if (!up) moved = false;
        if (up === root.hasAttribute("data-keyboard") && !grew) return;
        root.toggleAttribute("data-keyboard", up);
        clearTimeout(settling);
        if (up) toTop(field, 3);
    };
    const theirs = () => { moved = true; clearTimeout(settling); };
    const back = (event: Event) => {
        if (!(event.target instanceof Element && event.target.matches(TYPED))) return;
        moved = false;
        // A box that grows a line as they type has to stay whole.
        const box = event.type === "input" && root.hasAttribute("data-keyboard") && event.target.closest<HTMLElement>('[data-keyboard-top="whole"]');
        if (box) showWhole(box);
    };
    const BACK = ["pointerdown", "focusin", "input"];
    check();
    const target = view ?? window;
    target.addEventListener("resize", check);
    // Ahead of check, which focusin also calls.
    for (const type of BACK) document.addEventListener(type, back, true);
    document.addEventListener("focusin", check);
    document.addEventListener("focusout", check);
    for (const type of ["touchmove", "wheel"]) document.addEventListener(type, theirs, { capture: true, passive: true });
    return () => {
        clearTimeout(settling);
        target.removeEventListener("resize", check);
        document.removeEventListener("focusin", check);
        document.removeEventListener("focusout", check);
        for (const type of ["touchmove", "wheel"]) document.removeEventListener(type, theirs, { capture: true });
        for (const type of BACK) document.removeEventListener(type, back, true);
        root.removeAttribute("data-keyboard");
        root.style.removeProperty("--keyboard-covers");
    };
}
