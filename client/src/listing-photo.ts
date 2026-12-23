/** eBay serves the same photo at several sizes; ask for a larger one where it is shown big. */
export const largerPhoto = (url: string) => /^https:\/\/i\.ebayimg\.com\//.test(url) ? url.replace(/\/s-l\d+(\.\w+)$/, "/s-l500$1") : url;
/** A larger photo eBay doesn't serve falls back once to the thumbnail it came from. */
export const fallBack = (image: HTMLImageElement, original: string | undefined) => {
    if (image.dataset.fallback || !original) return;
    image.dataset.fallback = "1"; image.removeAttribute("srcset"); image.src = original;
};
