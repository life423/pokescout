# Pokescout

A local app for finding the best current eBay listing for a specific Pokémon card. You describe the card, optionally set a price range, and the app compares each matching listing by its delivered price (item price plus destination shipping, before tax) and by the card's condition as shown in the seller's photos.

The interface still carries the Pokémon Flipper branding.

## What a search does

1. **Interprets the description.** Every new description goes through AI interpretation before catalog matching, including a single name such as `Blastoise`. If one printing fits, the search starts. If several fit, you choose one first. An explicit choice is kept for repeated searches. A year you type is retained.
2. **Retrieves listings.** The app reads the first three relevance-ordered eBay result pages, up to 600 unique listings, and stops early if results run out. Sellers below 95% positive feedback are excluded. Sellers with no feedback data are kept and marked unknown. Your optional minimum and maximum totals are applied.
3. **Runs three automatic AI stages on the seller's photos:**
   - **Triage:** a quick identity check using one usable lead photo.
   - **Full assessment:** one combined review of the complete photo gallery. It confirms or corrects identity and gives an AI condition assessment plus separate AI estimated PSA and CGC grades. It can correct or reject triage findings.
   - **Comparison:** ranks copies that passed the first two stages by quality for the delivered price.
4. **Shows results.** Up to five recommended deals, each with its delivered total, photo-based condition, and a short reason. There is no slot reserved for the cheapest card, and no copy is recommended without a supported identity and numeric estimates.

Results show search coverage and any unresolved evidence. Each listing can be opened to view its full available photo gallery with enlargement, zoom and pan. Each card also has an "Ask about this card" chat, which answers from the saved photo findings and cites the supporting photos.

### What the app does not do

- It does not buy, bid, make offers or message sellers.
- "Find a deal" means the best current matching offer found. It does not mean a below-market price. Below-market valuation, grading economics and resale profit are reserved for a separate Flipper workflow that is not built yet.
- Catalog artwork is only a reference for recognition. It does not show the offered copy, and it is not a mint guarantee.
- AI estimates are estimates. They are not certified grades, and a photo estimate does not make a raw copy a graded slab.

See the [approved product plan](docs/PRODUCT_PLAN.md) for the roadmap and [search behavior and verification](docs/CARD_SEARCH.md) for current implementation status.

## Status

The three-stage search described above is implemented. The last offline checkpoint recorded 454 passing tests, and the fixture UI was checked at phone, tablet and desktop sizes. Live acceptance for this revision is still pending: Shining Magikarp, Ampharos Aquapolis and Blastoise searches have not yet been run end to end against real eBay and AI providers. Until those runs are recorded, the timing, provider cost and accuracy of live results are unverified.

## Requirements

- Node.js 24 (the version used in CI).
- eBay application credentials for live listing search.
- OpenAI credentials for AI features. These also require the persistent AI spending guard to be configured.
- Optional: a PKMNPrices API key for catalog lookups and reference images. TCGdex is used as a fallback.

## Run locally

```sh
npm ci
cp .env.example .env   # then fill in your own credentials
npm run build
npm run search
```

Open [localhost:3019](http://localhost:3019). `npm run search` starts the card-search workspace without starting the scheduled-auction worker. The regular `npm start` also runs the existing auction tools.

Configuration is read from `.env`. The variables are documented in `.env.example`. Provider keys are used only on the server and must never be placed in browser code.

## Storage

Local storage uses files (`POKEMON_FLIPPER_STORAGE=file`, the default). Azure SQL support is deferred and not part of the local workflow.

A new clone starts with no saved research, no spending ledger and no eBay quota history. Do not start with an empty cache to enable paid work. If you have an existing SQL database, move its data with `npm run data:migrate` and verify the result before switching. The migrated data should include saved listing reviews, AI task states, spending controls and the eBay quota. The SQL database is kept as an archive. Keep migrated data out of Git.

Local data lives in `data/` by default. Set `POKEMON_FLIPPER_DATA_DIR` to use another folder.

## Checks

```sh
npm run typecheck
npm test -- --test-concurrency=4
npm run build
```

Tests use isolated private storage and mock providers, so they make no eBay or AI calls. Optional SQL integration tests are skipped by the standard runner. GitHub Actions runs typecheck, tests and build, then starts the server to confirm it responds.

## Offline preview

The preview runs the UI with invented fixture data and makes no AI or eBay calls. Fixture prices, photos and condition estimates are labeled as test data and are not valuations.

```sh
npm run build
node --import tsx test/manual/card-search-preview.ts
```

Then open [localhost:3020](http://localhost:3020). The Blastoise fixture exercises the three stages, recommendations, galleries and chat. The Mewtwo fixture exercises ambiguous printing selection. Other fixtures simulate errors, empty results, slow responses, partial search and gallery or review failures.

## Not built yet

- Customer billing.
- Calibrated value-based outlier filtering.
- Monetary valuation and Flipper profit calculations.
- Shared cloud storage.

Optional matched recorded-sale context is loaded separately from the condition and current-offer comparison. Reusing saved analysis does not record new provider tokens or charge credits.

## Secrets and local state

Real `.env` files, data, caches, credentials, build outputs and local handoff notes are excluded by `.gitignore`. Only the blank `.env.example` is versioned.
