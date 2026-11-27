// Start the requested local search workspace without waking scheduled auctions.
// The regular start command and its existing auction behavior are unchanged.
process.env.POKEMON_FLIPPER_SEARCH_ONLY = "1";
process.env.PORT ??= "3019";
await import("./start.mjs");
