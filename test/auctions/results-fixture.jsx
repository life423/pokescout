import { createRoot } from "react-dom/client";
import { AuctionResults } from "../../client/src/components/auctions/AuctionResults.tsx";
import "../../client/src/styles/tokens.css";
import "../../client/src/styles/base.css";

const root = createRoot(document.getElementById("app"));
const now = Date.now();
const timestamp = seconds => new Date(now + seconds * 1000).toISOString();
const evidence = { photoCondition: "moderately-played", sellerCondition: "lightly-played", bidCountKnown: true, hasCurrentBid: true,
    nextSource: "calculated", forecast: "supported", salesUsed: 9, windowDays: 90, quoteAt: timestamp(-45) };
const card = { id: "a", title: "Charizard · Base Set 4/102 Holo Rare", url: "https://fixture.invalid/item", image: "https://fixture.invalid/card", endTime: timestamp(3500),
    currentBid: 320, nextBid: 325, bids: 12, shipping: 6, seller: "Sample shop", sellerFeedback: 99.8, grade: "MP",
    predicted: 364, range: {low: 255, high: 422}, evidence };
const second = { ...card, id: "b", title: "1999 Charizard 4/102 · Holo Unlimited", grade: "HP",
    endTime: timestamp(15_000), currentBid: 499.99, bids: 0, nextBid: 249.99, shipping: null,
    evidence: { ...evidence, photoCondition: "heavily-played", hasCurrentBid: false,
        nextSource: "listing", forecast: "insufficient", salesUsed: 2 } };
const state = { request: { windowHours: 10, criteria: { name: "Charizard", number: "4/102", set: "Base Set", year: 1999, finish: "holo", grader: "raw", edition: "unlimited" } },
    status: "done", total: 13, found: 15, completedSlots: 13, checked: 12, auctions: [card, second], market: {label: "Near Mint", price: null, others: []} };
window.actions = [];
const action = value => window.actions.push(value);
window.draw = mode => {
    const missing = forecast => ({ auctions: [{ ...card, predicted: null, evidence: {...evidence, forecast, sellerCondition: null} }] });
    const variants = {
        custom: { request: {...state.request, windowHours: 36} },
        deal: { auctions: [{ ...card, worth: 345 }, { ...second, worth: 440, predicted: 400 }] },
        past: { auctions: [{ ...card, worth: 300 }, { ...second, worth: 200, predicted: 182 }] },
        more: { left: 24 },
        last: { left: 1 },
        adding: { left: 24, status: "checking", total: 16, completedSlots: 5, earlier: { found: 15, checked: 12 } },
        "adding-failed": { left: 24, status: "error", error: {message: "The auction check took too long. Try again."}, earlier: { found: 15, checked: 12 } },
        "none-more": { auctions: [], left: 24 },
        working: { status: "checking", auctions: [] },
        interrupted: { stopped: "interrupted" },
        exhausted: { status: "error", error: {code: "NO_SEARCHES_LEFT", message: "No searches remain."}, auctions: [] },
        unpriced: missing("unavailable"), printing: missing("printing"), unlinked: missing("unlinked"), "lookup-failed": missing("lookup-failed"),
        stale: { auctions: [{ ...card, shipping: 0, evidence: {...evidence, quoteAt: timestamp(-301)} }] },
        "count-missing": { auctions: [{ ...second, evidence: {...second.evidence, bidCountKnown: false} }] },
        passed: { auctions: [{ ...card, predicted: 322 }] },
        end: { auctions: [{...card, endTime: new Date(Date.now() + 700).toISOString()}] },
        none: { auctions: [] },
    };
    root.render(<AuctionResults state={{...state, ...variants[mode]}} cardLabel="Unsubmitted edit"
        onWindowChange={action} onRetry={() => action("retry")} onCheckMore={() => action("more")} onBuyNow={() => action("buy")} />);
};
window.draw("done");
