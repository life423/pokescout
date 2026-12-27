// Everything the hosted site may keep as files, and why it needs it there. Every file saved
// or opened on hosted storage is billed, so a new kind has to be added here on purpose: tests
// fail on one that isn't listed. Before adding one, ask whether the site reads it back. If it
// doesn't, don't save it. If it can be worked out again for free, keep it in memory. If many
// small ones are always read together, save them as one file.

/** The start of a saved answer's key, up to its first colon. */
export const CACHE_KINDS: Record<string, string> = {
    // Paid answers: asking again costs money.
    "public-listing-analysis": "AI readings of a listing's photos, shared by every search",
    "card-listing-photo-review": "AI readings of listing photos in older searches",
    "card-search-interpretation": "What a typed search means",
    "card-value-scan": "Which card a scanned photo shows",
    "graded-photo-check": "What a graded card's photo shows",
    "mint-check": "Closer looks at cards that could be mint",
    "private-card-deal-selection": "The comparison at the end of a search",
    "private-listing-chat": "Answers to questions about a listing",
    "sale-title-read": "AI readings of sale titles",
    "training-intake": "AI readings of our own training photos",
    "user-photo-grade": "Grades of a person's own photos",
    "value-title-read": "One sale title's condition",
    "value-title-reads": "A card's sale title conditions, together",
    // Limited or slow lookups.
    "browse-page": "eBay result pages, reused for a short time",
    catalog: "Card lookups and what a catalog picture shows",
    ebay: "Listing details, so eBay isn't asked twice",
    pkmnprices: "Price answers, which use credits",
    psa: "Certificate lookups",
    tcgdex: "Card names and sets",
    "raw-search-summaries": "A search's short listing details, many in one file",
    // Work in progress and records built from the above.
    "auction-learned": "The current auction price model",
    "listing-identity-receipt": "Which card a listing's photos showed, so a stronger reading is never lost",
    "private-listing-review": "A search's listing results, to continue it after an update",
    "private-search-work": "A search's plan, to continue it after an update",
    "value-sales": "A card's sales on Check value",
    "value-series": "A card's price line on Check value",
};

/** The first folder or file name inside the data folder. A test looks for new ones in the code. */
export const DATA_FILES: Record<string, string> = {
    accounts: "Accounts and sign-ins",
    "ai-response-recovery": "Paid answers that arrived but couldn't be saved yet",
    "ai-spending.json": "What AI has cost, which holds the spending limits",
    "ai-usage": "A daily log of AI calls, added to about once a second at most",
    "catalog-photos": "Card pictures",
    "dev-replays": "Recorded searches, only on a development computer",
    "ebay-buyers": "Each person's eBay connection",
    "ebay-daily-budget": "eBay calls used today",
    "ebay-search-budgets": "eBay calls used by each search",
    flips: "The flip watch",
    "grade-store": "Every grade we paid for, used by the site and phone",
    "market-data.sqlite": "Price history",
    movers: "The daily price movers",
    "my-grades": "Grades people saved",
    "overnight-cards.json": "Which cards to grade overnight",
    "past-searches": "Recent cards",
    "price-cache": "Saved answers, by the kinds above",
    "price-research-budgets": "Price credits used by each search",
    "provider-usage": "What is left of each provider's allowance",
    "sales-leases": "Locks for a card's sales",
    "series-leases": "Locks for a card's price line",
    "shipping-destination.json": "The delivery ZIP",
    "shipping-destinations": "Each person's delivery ZIP",
    "snipe-groups.json": "Bids that belong together",
    "snipe-outcomes.json": "How bids ended",
    "sniper-queue.json": "Bids waiting to be placed",
    "spending-owner.lockfile": "Which copy of the app may spend money",
    "summary-leases": "Locks for a search's listing details",
    "training-photos": "Photos people sent with their grades",
};

const reported = new Set<string>();
// What is being saved may have been paid for, so the hosted app says so in its log and still saves it.
export function checkCacheKind(key: string): void {
    const kind = key.split(":", 1)[0];
    if (Object.hasOwn(CACHE_KINDS, kind)) return;
    const message = `"${kind}" isn't listed in server/storage/saved-files.ts, so it shouldn't be saved on hosted storage.`;
    if (process.env.NODE_TEST_CONTEXT) throw new Error(message);
    if (!reported.has(kind)) { reported.add(kind); console.error(message); }
}
