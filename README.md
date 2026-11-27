# Pokescout

A local Pokémon card app that compares current eBay offers. The current interface retains the Pokémon Flipper branding.

Describe a card, select its printing, set an optional price range, and compare item price plus quoted shipping before tax. The app can automatically review listing titles and seller photos to help resolve missing card details.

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

The eBay application credentials enable listing search. OpenAI credentials enable AI features only when the persistent spending guard is also configured. A new clone intentionally contains no account state, spending ledger, buyer credentials or saved research. Existing installations must retain their original storage configuration, data path and owner rather than resetting accounting to enable paid work.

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
