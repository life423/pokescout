export type GalleryLoadStates = Record<string, { loading?: boolean; error?: string }>;

/** Stop pending work without discarding photos or completed listing evidence. */
export function stopPendingListingRequests(galleries: Map<string, AbortController>, questions: Map<string, AbortController>,
    updateGalleries: (update: (previous: GalleryLoadStates) => GalleryLoadStates) => void) {
    const stoppedGalleryIds = [...galleries.keys()];
    galleries.forEach(request => request.abort(new DOMException("Photo loading stopped.", "AbortError")));
    galleries.clear();
    questions.forEach(request => request.abort(new DOMException("The question was stopped. Please try again.", "AbortError")));
    questions.clear();
    if (stoppedGalleryIds.length) updateGalleries(previous => ({ ...previous, ...Object.fromEntries(stoppedGalleryIds.map(id =>
        [id, { loading: false, error: "Photo loading stopped. Retry to load the full gallery." }])) }));
}
