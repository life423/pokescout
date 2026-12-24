import assert from "node:assert/strict";
import test from "node:test";
import { stopPendingListingRequests, type GalleryLoadStates } from "../../client/src/components/find/listing-request-cancellation.ts";

test("stopping a search aborts pending galleries and exposes retry without changing completed gallery state", () => {
    const first = new AbortController(), second = new AbortController();
    const galleries = new Map([["first", first], ["second", second]]);
    const loaded = {}, existingError = { error: "An earlier image could not load." };
    let state: GalleryLoadStates = { first: { loading: true }, second: { loading: true }, loaded, failed: existingError };
    stopPendingListingRequests(galleries, new Map(), update => { state = update(state); });
    assert(first.signal.aborted); assert(second.signal.aborted); assert.equal(galleries.size, 0);
    for (const id of ["first", "second"]) {
        assert.equal(state[id]!.loading, false);
        assert.match(state[id]!.error!, /stopped.*Retry.*full gallery/);
    }
    assert.equal(state.loaded, loaded); assert.equal(state.failed, existingError);
});

test("a queued cancellation state update retains its stopped IDs and other completed state", () => {
    const galleries = new Map([["pending", new AbortController()]]);
    let scheduled: ((previous: GalleryLoadStates) => GalleryLoadStates) | undefined;
    stopPendingListingRequests(galleries, new Map(), update => { scheduled = update; });
    assert.equal(galleries.size, 0); assert(scheduled);
    const completed = {}, state = scheduled({ pending: { loading: true }, completed });
    assert.equal(state.pending!.loading, false); assert.equal(state.completed, completed);
    assert.match(state.pending!.error!, /Retry/);
});

test("stopping pending chat rejects with a retryable reason and settles its consumer without touching loaded galleries", async () => {
    const question = new AbortController(), questions = new Map([["card", question]]);
    let pending = true;
    const answer = new Promise((_resolve, reject) => question.signal.addEventListener("abort", () => reject(question.signal.reason), { once: true }))
        .finally(() => { pending = false; });
    stopPendingListingRequests(new Map(), questions, () => assert.fail("No gallery state changed"));
    await assert.rejects(answer, error => error instanceof DOMException && error.name === "AbortError" && /question was stopped.*try again/i.test(error.message));
    assert.equal(pending, false); assert.equal(questions.size, 0);
});
