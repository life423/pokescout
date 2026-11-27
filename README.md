# Pokescout

A local Pokémon card app that compares current eBay offers. The current interface retains the Pokémon Flipper branding.

Describe a card, set an optional price range, and compare item price plus quoted shipping before tax. A confirmed card proceeds directly to search; if several cards fit, selecting one starts the search once its finish is resolved. The selected card shows catalog reference artwork and identity details.

After eBay listings arrive, the app automatically reviews titles and seller photos starting with the lowest quoted total. It continues past uncertain matches and stops when the remaining quotes exceed a valid reviewed offer, within the refreshed 20-listing pool. Each review can read up to three seller photos; this is not a three-card search limit.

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

A new clone intentionally contains no account state, spending ledger, buyer credentials or saved research. Existing installations must retain their original storage configuration, data path and owner rather than resetting accounting to enable paid work.

## Check the code

```sh
npm run typecheck
npm test -- --test-concurrency=4
npm run build
```

Tests isolate local storage and mock providers. Optional SQL integration checks are skipped by the standard runner. GitHub Actions runs the same checks without production credentials.

## Secrets and local state

Real `.env` files, data, caches, credentials, build outputs and local handoff notes are ignored. Only the blank `.env.example` is versioned. Keep provider keys on the server; do not put them into browser code or commit history.

See [search behavior](docs/CARD_SEARCH.md) and the [UI palette](docs/PALETTE.md).
