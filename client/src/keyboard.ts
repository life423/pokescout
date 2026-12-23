/** Puts a phone's on-screen keyboard away once a search starts, so it doesn't cover the results. With a mouse, focus stays in the box. */
export function closeKeyboard() {
    if (!window.matchMedia("(pointer: coarse)").matches) return;
    const field = document.activeElement;
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) field.blur();
}
