/** Runs in the page: words that are cut off, split over two lines or under another text, in these elements. */
export function cutText(elements) {
    const wrong = new Set();
    for (const element of elements) {
        const words = [], walk = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), range = document.createRange();
        while (walk.nextNode()) {
            const node = walk.currentNode, parent = node.parentElement;
            if (!parent.checkVisibility({ opacityProperty: true }) || getComputedStyle(parent).clipPath !== "none") continue;
            // A line may break after a dash or slash.
            for (const { 0: word, index } of node.data.matchAll(/[^\s/-]+/g)) {
                range.setStart(node, index); range.setEnd(node, index + word.length);
                const [first, ...more] = range.getClientRects();
                if (!first) continue;
                if (more.some(rect => rect.top - first.top > 2)) wrong.add(`split: ${word}`);
                for (let box = parent; box && element.contains(box); box = box.parentElement) {
                    const { left, right, top, bottom } = box.getBoundingClientRect();
                    if (getComputedStyle(box).overflow !== "visible" && (first.right > right + 1 || first.left < left - 1 || first.top > bottom || first.bottom < top)) wrong.add(`cut: ${word}`);
                }
                const other = words.find(({ rect }) => first.left < rect.right - 1 && rect.left < first.right - 1 && first.top + first.height * .3 < rect.bottom - rect.height * .3 && rect.top + rect.height * .3 < first.bottom - first.height * .3);
                if (other) wrong.add(`${word} over ${other.word}`);
                words.push({ word, rect: first });
            }
        }
    }
    return [...wrong];
}

/** Shows the page as a phone set to its largest text does, or to another `size`: every text grows, the space around it doesn't. Needs a page with isMobile. */
export const largestText = (page, size = 2) => page.evaluate(async zoom => {
    const root = document.documentElement, { readTextZoom } = await import("/client/src/text-zoom.ts");
    root.style.setProperty("-webkit-text-size-adjust", `${zoom * 100}%`, "important");
    // The new size can take a few frames to show.
    for (let i = 0; i < 200 && root.style.getPropertyValue("--text-zoom") !== String(zoom); i++) {
        await new Promise(requestAnimationFrame);
        readTextZoom();
    }
}, size);
