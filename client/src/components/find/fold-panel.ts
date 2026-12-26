import { reducedMotion } from "../../motion.ts";

// The phone's progress panel folding into its slim bar, and back. The cards in the row fly into the bar's small stack one after
// another while the panel closes over them, and deal back out of it when it opens. Both sizes are the real page; only the flying
// cards are copies, and they are gone when they land.

const FOLD_MS = 460, FLIGHT_MS = 380, STAGGER_MS = 28, MOST_CARDS = 7;
const EASE = "cubic-bezier(0.22, 1, 0.36, 1)", FLIGHT = "cubic-bezier(0.5, 0, 0.2, 1)";

type Spot = { left: number; top: number; width: number; height: number; turn: number };
type Look = { image: HTMLImageElement; shadow: string; filter: string };
export type PanelView = { height: number; radius: string; track: DOMRect | undefined; cards: Array<Spot & Look>; stack: Spot[] };

const parts = (view: HTMLElement) => ({
    surface: view.querySelector<HTMLElement>("[data-fold-surface]") ?? view, track: view.querySelector<HTMLElement>("[data-fold-track]"),
    row: view.querySelector<HTMLElement>("[data-inspection-row]"), stack: view.querySelector<HTMLElement>("[data-fold-stack]"),
});
/** Where a card sits before any turn, so a turned one is not measured by its corners. */
const spotOf = (node: HTMLElement, origin: DOMRect): Spot => {
    const box = node.getBoundingClientRect(), width = node.offsetWidth, height = node.offsetHeight;
    return { left: box.left + (box.width - width) / 2 - origin.left, top: box.top + (box.height - height) / 2 - origin.top, width, height, turn: Number(node.dataset.turn ?? 0) };
};

/** What the panel looks like now, in either size. */
export function readPanel(view: HTMLElement): PanelView {
    const { surface, track, row, stack } = parts(view), origin = view.getBoundingClientRect(), edge = row?.getBoundingClientRect().right ?? 0;
    // A card that is still sliding into the row or the stack is measured where it will stop.
    for (const list of [row, stack]) for (const moving of list?.getAnimations({ subtree: true }) ?? []) if (moving instanceof CSSAnimation && moving.animationName.includes("arrive")) moving.finish();
    const cards = [...row?.querySelectorAll<HTMLElement>("[data-photo-id]") ?? []].flatMap(card => {
        const image = card.querySelector("img"), thumb = image?.parentElement;
        if (!image || !thumb || thumb.getBoundingClientRect().left > edge - 48) return [];
        const style = getComputedStyle(thumb);
        return [{ ...spotOf(thumb, origin), image, shadow: style.boxShadow, filter: style.filter }];
    }).slice(0, MOST_CARDS);
    return { height: surface.offsetHeight, radius: getComputedStyle(surface).borderRadius, track: track?.getBoundingClientRect(), cards, stack: [...stack?.children ?? []].map(card => spotOf(card as HTMLElement, origin)) };
}

/** Moves from the size it had to the one it has now. pinned: the page below keeps its place, so only the panel's own edge moves.
 * Returns a way to end it at once. */
export function foldPanel(view: HTMLElement, before: PanelView, pinned: boolean): () => void {
    if (reducedMotion()) return () => undefined;
    const after = readPanel(view), { surface, track, row, stack } = parts(view), closing = after.height < before.height;
    const running: Animation[] = [], copies: HTMLElement[] = [];
    const play = (node: Element | null | undefined, frames: Keyframe[] | PropertyIndexedKeyframes, options: KeyframeAnimationOptions) => { if (node) running.push(node.animate(frames, { easing: EASE, fill: "backwards", ...options })); };

    const margin = parseFloat(getComputedStyle(surface).marginBottom);
    const rest = pinned ? (height: number) => ({ marginBottom: `${margin + after.height - height}px` }) : () => ({});
    play(surface, [{ height: `${before.height}px`, minHeight: 0, borderRadius: before.radius, overflow: "clip", ...rest(before.height) },
        { height: `${after.height}px`, minHeight: 0, borderRadius: after.radius, overflow: "clip", ...rest(after.height) }], { duration: FOLD_MS, delay: closing ? 120 : 0 });
    if (track && before.track && after.track) play(track, [{ marginRight: `${after.track.width - before.track.width}px`, transform: `translateY(${before.track.top - after.track.top}px)` }, { marginRight: 0, transform: "none" }], { duration: FOLD_MS });
    for (const part of view.querySelectorAll("[data-fold-fade]")) play(part, { opacity: [0, 1] }, { duration: 200, delay: closing ? 240 : 160 });

    const fan = closing ? before.cards : after.cards, pile = closing ? after.stack : before.stack;
    if (!fan.length || !pile.length) return () => { for (const animation of running) animation.cancel(); };
    const last = (fan.length - 1) * STAGGER_MS + FLIGHT_MS;
    fan.forEach((card, index) => {
        const copy = document.createElement("span"), image = card.image.cloneNode() as HTMLImageElement, home = pile[Math.min(index, pile.length - 1)]!;
        image.loading = "eager";
        image.style.cssText = "display:block;width:100%;height:100%;object-fit:cover;border-radius:inherit";
        copy.append(image);
        copy.setAttribute("aria-hidden", "true");
        copy.style.cssText = `position:absolute;z-index:${MOST_CARDS + 1 - index};left:${card.left}px;top:${card.top}px;width:${card.width}px;height:${card.height}px;border-radius:4px;pointer-events:none;box-shadow:${card.shadow};filter:${card.filter}`;
        view.append(copy);
        copies.push(copy);
        const x = home.left + home.width / 2 - card.left - card.width / 2, y = home.top + home.height / 2 - card.top - card.height / 2, size = home.height / card.height;
        const inRow = { transform: "none" }, inPile = { transform: `translate(${x}px, ${y}px) rotate(${home.turn}deg) scale(${size})` };
        // Halfway it lifts and leans the way it travels, so the cards follow an arc instead of a line.
        const between = { transform: `translate(${x * .5}px, ${y * .5 - 14}px) rotate(${closing ? 10 : -8}deg) scale(${(1 + size) / 2 + .1})` };
        // Closing, the cards nearest the stack go first. Opening, the farthest is dealt first.
        const order = closing ? fan.length - 1 - index : index;
        play(copy, closing ? [inRow, between, inPile] : [inPile, between, inRow], { duration: FLIGHT_MS, delay: order * STAGGER_MS, easing: FLIGHT, fill: "both" });
    });
    // The real cards show once their copies have landed on them.
    if (closing) play(stack, [{ opacity: 0, transform: "none" }, { opacity: 0, transform: "none", offset: .62 }, { opacity: 1, transform: "scale(1.22)", offset: .78 }, { opacity: 1, transform: "none" }], { duration: last / .78, easing: "linear" });
    else play(row, [{ opacity: 0 }, { opacity: 0, offset: .82 }, { opacity: 1 }], { duration: last + 60, easing: "linear" });
    const clear = () => { for (const copy of copies) copy.remove(); };
    const timer = setTimeout(clear, last + 80);
    return () => { clearTimeout(timer); clear(); for (const animation of running) animation.cancel(); };
}
