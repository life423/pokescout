# Pokescout

A local Pokémon card app that compares current eBay offers. The current interface retains the Pokémon Flipper branding.

Describe a card, set an optional price range, and compare item price plus quoted shipping before tax. Every submitted description goes through AI interpretation before catalog matching, including a single name. A confirmed card proceeds directly to search; if several cards fit, selecting one starts the search once its finish is resolved. The selected card shows catalog reference artwork and identity details. Repeated searches retain the original description and explicitly requested year while respecting edited filters.

Searches retrieve the first three relevance-ordered pages, up to 600 unique listings, then automatically run three AI stages: lightweight photo triage, full-photo identity and condition assessment, and comparison of quality for the current delivered price. Detail checks and triage progress together; there are no separate 40-listing or 12-condition quotas. Known sellers below 95% positive feedback are excluded. Up to five picks explain their condition and price tradeoffs. No slot is reserved for the cheapest card. Recommended raw copies require supported identity, numerical AI estimates for PSA and CGC, and fresh destination-specific terms.

Open a listing for its complete available seller gallery, enlargement, zoom and pan. Initial triage uses one usable lead photo. Plausible copies then receive one combined full-gallery identity and condition assessment, within the image-payload bounds. This closer assessment can correct or reject triage findings. There is no Deep dive button. Clear photo evidence can correct mistaken seller details. Each card also has an Ask about this card chat that explains its saved findings and opens the supporting photos.

“Find a deal” means the best current matching offer found. Below-market valuation and resale profit belong to the separate Flipper workflow. Search coverage and unresolved evidence are shown explicitly.

## Run locally

Use Node.js 24 or later.

```sh
npm ci
```

Copy `.env.example` to `.env` and fill in your own credentials locally. Then:

```sh
npm run build
npm run search
```

Open [localhost:3019](http://localhost:3019). The `search` command starts the card-search workspace without starting the scheduled-auction worker. Existing auction tools remain in the source.

The eBay application credentials enable listing search. OpenAI credentials enable AI features only when the persistent spending guard is also configured. A configured PKMNPrices key is used for fresh targeted catalog lookups and reference images, with TCGdex fallback and supplemental metadata. Accepted cached evidence is reused; existing provider accounting still applies. Catalog artwork does not promise the seller's copy is mint or identical in edition.

A new clone intentionally contains no account state, spending ledger, buyer credentials or saved research. The local app uses file storage; Azure SQL is deferred. Existing SQL installations need a verified export before switching: preserve current documents, provider caches, accepted and unresolved AI task records, spending controls and the eBay account quota. Never reset accounting or start with an empty cache to enable paid work. Keep migrated data outside Git.

For a new independent installation, run `npm run setup:local` to enable local AI spending at the built-in per-search limit. Spending history and cached results are specific to that installation. Repeating setup preserves existing controls and records.

## Switch between Windows and Mac

Use one computer for live searches at a time. Keep each computer's provider credentials in its own ignored `.env`. Use the same Git commit and eBay application on both. Configure each machine's data location locally with `POKEMON_FLIPPER_DATA_DIR` if needed.

1. Finish active searches and stop PokéScout and any other process using its data or eBay quota on both computers. An open browser tab alone is fine.
2. On the computer you just used, run `npm run handoff -- export "PATH"`. Choose a fresh folder name in a private transfer location outside the checkout. Its parent folder must exist. Wait for the verified-snapshot message and for the entire folder to finish transferring.
3. On the receiving computer, run `npm run handoff -- import "PATH"` with the local path to that snapshot. After verification, start the app with `npm run search`. Export a new snapshot from this computer before switching back.

The snapshot includes private runtime data, the spending ledger, caches, and the configured eBay application's local quota and pacing records. Use private storage. Each import checks file hashes, account, revision and snapshot history. An independently changed destination needs reconciliation. On the first import, preserve any pre-existing destination state before proceeding. A successful replacement prints the backup location. After an interrupted import, keep the app stopped and retain the sibling backup and incoming directories for recovery.

For an initial ZIP collected manually, extract it into a separate private staging folder. Verify its checksum against the sender's, reconcile its data and quota with the receiving machine, then use that restored machine as the source of the first managed export. Browser login sessions and open tabs may need to be re-established locally.

## Check the code

```sh
npm run typecheck
npm test -- --test-concurrency=4
npm run build
```

Tests isolate local storage and mock providers. Optional SQL integration checks are skipped by the standard runner. GitHub Actions runs the same checks without production credentials.

For the offline browser fixture, build the client and run `node --import tsx test/manual/card-search-preview.ts`, then open [localhost:3020](http://localhost:3020). Fixture prices and condition estimates are invented and prominently labeled; its example images use public seller-image URLs. It makes no AI or listing API calls. The Blastoise fixture with Any condition and no price ceiling exercises three automatic stages, recommendations, galleries and chat. Mewtwo exercises ambiguous catalog selection. Error, Empty, Slow, Search partial and review/gallery error scenarios are also available.

Customer billing, calibrated value-based outlier filtering, monetary valuation and Flipper profit calculations remain roadmap work. Optional matched recorded-sale context is separate from the condition and current-offer comparison. Reusing saved analysis does not record new provider tokens or charge customer credits.

## Secrets and local state

Real `.env` files, data, caches, credentials, build outputs and local handoff notes are ignored. Only the blank `.env.example` is versioned. Keep provider keys on the server; do not put them into browser code or commit history.

See [search behavior and verification](docs/CARD_SEARCH.md), the [approved product plan](docs/PRODUCT_PLAN.md), and the [UI palette](docs/PALETTE.md).
