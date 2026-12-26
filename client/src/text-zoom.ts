/** Android enlarges every text in the app by the phone's text size, also one capped by the screen's width ("min(1rem, 4.6vw)").
 * Such a cap divides by --text-zoom to hold. The screen's own measures don't grow, so a layout
 * that stacks for large text asks for --large-text. Changing the phone's text size opens the app again, so once is enough. */
export function readTextZoom() {
    const root = document.documentElement, probe = document.createElement("span"), pen = document.createElement("canvas").getContext("2d");
    probe.textContent = "mmmmmmmmmm";
    probe.style.cssText = "position:absolute;visibility:hidden;white-space:nowrap;letter-spacing:0;font:400 16px/1 sans-serif";
    root.append(probe);
    const shown = probe.getBoundingClientRect().width;
    probe.remove();
    if (!pen) return;
    pen.font = "400 16px sans-serif";
    const zoom = shown / pen.measureText(probe.textContent).width;
    const held = zoom > 1.02 && zoom < 5 ? Math.round(zoom * 100) / 100 : 1;
    root.style.setProperty("--text-zoom", String(held));
    root.style.setProperty("--large-text", held >= 1.5 ? "1" : "0");
}
