# Pokescout

A local Pokémon card app that compares current eBay offers. The current interface retains the Pokémon Flipper branding.

Describe a card, set an optional price range, and compare item price plus quoted shipping before tax. Every submitted description goes through AI interpretation before catalog matching, including a single name. A confirmed card proceeds directly to search; if several cards fit, selecting one starts the search once its finish is resolved. The selected card shows catalog reference artwork and identity details. Repeated searches retain the original description and explicitly requested year while respecting edited filters.

Ungraded searches retrieve up to three pages (two by relevance, then one by price), up to 600 unique listings, then automatically run three AI stages: lightweight photo triage, full-photo identity and condition assessment using the largest available seller images, and comparison of quality for the current delivered price. Detail checks and triage progress together; there are no separate 40-listing or 12-condition quotas. Known sellers below 95% positive feedback are excluded. Up to five picks explain their condition and price tradeoffs. No slot is reserved for the cheapest card. Recommended raw copies require supported identity, numerical AI estimates for PSA and CGC, and fresh destination-specific terms.

With a set, collector number and condition selected, an ungraded search keeps checking its listing queue while photo assessments come back. After 75 seconds without a successful photo check, it stops starting new reviews and lets checks already underway finish. If checking pauses without a pick, **Finish checking** resumes the same search. A finished search counts listings excluded for unverifiable photo evidence. Failed downloads can be retried.

An ungraded search has a $3 OpenAI cap, including administrators; photo reviews stop at $2.75 to leave up to 25¢ for the final comparison. A lower configured per-search limit still applies. Before dispatch, the ledger reserves a conservative maximum based on the supported models' published context and pricing limits, including concurrent requests; uncertain receipts retain a conservative charge. These limits depend on the provider honoring its published metering and prices. The separate 25¢ per-search cost goal is not yet validated. Once five cheaper supported Near Mint copies meet the grade threshold, the price ceiling still keeps candidates within 20% of the cheapest qualifying copy for review.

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

## Who can use it

Pokescout has one owner. Set `POKESCOUT_OWNER_EMAIL` (your Google account's email) and `POKESCOUT_OWNER_GOOGLE_SUB` (its permanent Google ID) in `.env`. Only that Google account can sign in. Anyone else is turned away at Google's return, before an account record is made for them. Every `/api` route needs the owner's session, except sign-in status, start sign-in and sign-out. With no owner email set, nobody can sign in.

The server listens on 127.0.0.1 only and answers only requests addressed to `localhost`. It also adds rate limits on top of the daily AI, PKMNPrices and eBay spend caps, and sends browser security headers. Sessions last 30 days from their last use. Keep the Google OAuth app in Testing mode, with only the owner as a test user, so Google refuses everyone else too.

## Run in Docker

```sh
docker compose up -d --build
```

The image is distroless and runs as an unprivileged user with a read-only filesystem. It holds no secrets: compose reads `.env` when the container starts. Saved data lives in the `pokescout-data` volume, and the port is published on `127.0.0.1:3019` only. Stop `npm run search` first, because both use port 3019. Development still uses `npm run dev` or `npm run search:dev`.

## Hosting at pokescout.drewclark.io

Every push to `main` runs the checks and security scans (`deploy.yml`). When they pass, it builds the image, pushes it to the private registry `pokescoutacr`, and updates the Azure Container App `pokescout` in `rg-pokescout-app`. Then it waits until `/healthz` answers with the new commit. If it never does, it rolls back to the previous image. GitHub signs in to Azure with OpenID Connect, so no Azure password is stored in GitHub.

Two locks guard the hosted app. Azure's built-in sign-in (Easy Auth, Google) stops anyone who isn't signed in before they reach the app. Then the app's owner check admits only the owner's account. `/healthz` (it answers `ok <commit>`), `/terms` and `/privacy` are outside the first lock. The app answers only `POKESCOUT_PUBLIC_ORIGIN` over https, so the cloud's default address gets nothing. Keys are Container App secrets. Saved data is on the Azure Files share `data` in `stpokescoutdata`. The market cache lives on the replica's local disk, because SQLite needs it. The app runs one replica at most and scales to zero when idle. While any snipe is scheduled, the app visits its own `/healthz` every two minutes so it stays awake until the snipe has fired; once nothing is pending it sleeps again.

eBay allows one OAuth return address per keyset, so the hosted app and local installs share one: `ebay-return.html`. Each sign-in's state starts with where it began (`h.` for the hosted app, `l<port>.` for this computer) and the page sends the browser back there. Saved eBay buyer sign-ins are encrypted with `POKESCOUT_BUYER_KEY` (a Container App secret) on the host, where the home folder is read-only.

## Android app

The Android app (Capacitor, in `mobile/`) opens the hosted Pokescout at https://pokescout.drewclark.io in its own WebView and never opens the browser. It signs in with Google's account sheet on the phone. The ID token passes both locks: the site's Azure sign-in gate (`/.auth/login/google`, which answers with a token the app sends on every request) and Pokescout's owner-only sign-in (`/account/google/app-sign-in`). Google allows the sheet only in an app signed with a key listed under the Google Cloud project's Android client (package `app.pokescout`); it lists the Windows PC's debug key, so an APK built on another computer needs that computer's key added there.

Run `npm run android` (Android Studio installed) and install `mobile/android/app/build/outputs/apk/debug/app-debug.apk` with `adb install -r` over USB or wireless debugging.

## Switch between Windows and Mac

Use one computer for live searches at a time. Keep each computer's provider credentials in its own ignored `.env`. Use the same Git commit and eBay application on both. Configure each machine's data location locally with `POKEMON_FLIPPER_DATA_DIR` if needed.

1. Finish active searches and stop PokéScout and any other process using its data or eBay quota on both computers. An open browser tab alone is fine.
2. On the computer you just used, run `npm run handoff -- export "PATH"`. Choose a fresh folder name in a private transfer location outside the checkout. Its parent folder must exist. Wait for the verified-snapshot message and for the entire folder to finish transferring.
3. On the receiving computer, run `npm run handoff -- import "PATH"` with the local path to that snapshot. After verification, start the app with `npm run search`. Export a new snapshot from this computer before switching back.

The snapshot includes private runtime data, the spending ledger, caches, and the configured eBay application's local quota and pacing records. Use private storage. Each import checks file hashes, account, revision and snapshot history. An independently changed destination needs reconciliation. On the first import, preserve any pre-existing destination state before proceeding. A successful replacement prints the backup location. After an interrupted import, keep the app stopped and retain the sibling backup and incoming directories for recovery.

For an initial ZIP collected manually, extract it into a separate private staging folder. Verify its checksum against the sender's, reconcile its data and quota with the receiving machine, then use that restored machine as the source of the first managed export. Browser login sessions and open tabs may need to be re-established locally.

## eBay production quota and account deletion

PokéScout checks Developer Analytics on the first Browse request and refreshes during use at roughly one-minute intervals. Each production App ID has separate standard and bulk counters. Reservations include failed or uncertain dispatches and retain the higher local count until the confirmed reset. A verified open window remains usable during a temporary Analytics outage. If Analytics is unreachable after the daily reset or on a new ledger, PokéScout assumes eBay's next 08:00 UTC reset and the last known limit (5,000 when none is known), keeps any calls already counted, and reconciles with the next Analytics report. If Analytics answers without a getItems (bulk) allowance, listing details are read one at a time. Seller cleanup skips and logs unreadable cache files, backs off retries up to hourly, and recovers a lock whose recorded owner process on this machine has stopped (a lock without an owner record is never taken). Never delete a quota file to bypass a hold. A grant of 20,000 standard calls allows 18,000 ordinary reservations with the 10% reserve.

The file-backed app runs seller cleanup on startup and hourly. The separate notification service must stay available even when the search UI is stopped. It needs the **same active data directory**, with read/write access and working exclusive file creation and atomic rename. Each process needs the current code. A deployment with an empty or unrelated disk cannot clean the app’s cached records.

1. Use the production application credentials and file storage. Set `EBAY_DELETION_ENDPOINT` to the exact public HTTPS URL ending in `/ebay/account-deletion`, without a query, fragment or trailing slash. Set `EBAY_DELETION_VERIFICATION_TOKEN` privately to 32–80 random letters, digits, underscores or hyphens. Use the same value in the eBay portal. Keep credentials and tokens out of code, tickets, logs and browser bundles.
2. Run `npm run ebay:deletions` under a process supervisor. The default binding is `127.0.0.1:3021`. Override the port with `EBAY_DELETION_PORT`. Configure a stable TLS reverse proxy for only that path. Preserve GET challenge parameters, the exact JSON POST bytes and the X-EBAY-SIGNATURE header. Keep the search server private. Limit abusive requests at the proxy and disable logging of headers, bodies and queries.
3. Confirm the public GET returns the correct challenge digest. In Application Keys, select the matching production app and open Notifications → Marketplace Account Deletion. When ready, replace any no-storage exemption with a subscription. Configure a monitored alert address, URL and verification token. Confirm eBay's challenge succeeds, then use Send Test Notification and check delivery, cleanup and the enabled status. Follow [eBay’s deletion guide](https://developer.ebay.com/develop/guides/buy/marketplace-user-account-deletion).
4. Monitor service errors and successful cleanup counts. A 202 means a verified event was recorded. The cleanup worker retries incomplete scans after one minute and on restart. A 412 means missing or invalid signature. A 503 means a trusted key or durable storage was unavailable. Investigate persistent errors and check the alert mailbox. Never remove a lock while a writer may still be alive.

The service handles seller fields in the active file cache, including raw pages, listing details, inventory and reviews. It keeps only hashed identifiers and notification IDs for matching, retry and replay suppression. Completed records age out after seven days. Pending events remain until cleanup succeeds. The deletion worker needs POKESCOUT_SQL_SERVER and access to the same observation database used by the writers. Missing SQL settings or failed SQL cleanup leave notices pending even on a file-only installation. Local seller redaction still runs. Repair unreadable seller cache files before retrying. On upgrade the worker rechecks retained receipts that lack purge confirmation. Already discarded notices require separate reconciliation. The hourly sweep removes seller objects up to an hour before expiry and catches up after downtime. It preserves other listing evidence, billing, quota, and app accounts. Handle independent copies such as old handoffs, backups, exports, other devices and third-party data separately. Before restoring, ensure the latest deletion records are available and repeat cleanup. Do not register a sleeping laptop or a transient tunnel as a permanent receiver.

Run the isolated tests with `node --import tsx --test test/ebay/account-deletion.test.ts test/ebay/deletion-service.test.ts test/ebay/quota-sync.test.ts`. They use temporary files, synthetic event signatures and mocked eBay responses.

## Check the code

```sh
npm run hooks:install  # once per clone
npm run check:local
```

The tracked pre-push hook runs typechecking, the complete offline unit, workflow and regression suite, Chrome browser tests and the production build on this PC. It stops on failure or a mismatch between the checkout and the commit being pushed. Install Chrome and run npm ci first. The optional SQL integration test needs a separate database and stays outside the offline gate. Live provider and Android device checks are separate manual audits.

Add a regression for each distinct failure under test/. Tests are local by default. Only auth, spending limits and buyer protections use [critical:name] tags. Register the tag and file in scripts/test.mjs. Run npm run test:critical to check the deployment subset. A missing or skipped required case fails the gate.

Main deployment requires typechecking, the critical subset, a build and a gitleaks scan. Pull requests and weekly jobs also run dependency audits, Semgrep, Trivy and container smoke checks. Production health checks and rollback stay in the release job.

For the offline browser fixture, build the client and run `node --import tsx test/manual/card-search-preview.ts`, then open [localhost:3020](http://localhost:3020). Fixture prices and condition estimates are invented and prominently labeled; its example images use public seller-image URLs. It makes no AI or listing API calls. The Blastoise fixture with Any condition and no price ceiling exercises three automatic stages, recommendations, galleries and chat. Mewtwo exercises ambiguous catalog selection. Error, Empty, Slow, Search partial and review/gallery error scenarios are also available.

Customer billing, calibrated value-based outlier filtering, monetary valuation and Flipper profit calculations remain roadmap work. Optional matched recorded-sale context is separate from the condition and current-offer comparison. Reusing saved analysis does not record new provider tokens or charge customer credits.

## Secrets and local state

Real `.env` files, data, caches, credentials, build outputs and local handoff notes are ignored. Only the blank `.env.example` is versioned. Keep provider keys on the server; do not put them into browser code or commit history.

See [search behavior and verification](docs/CARD_SEARCH.md), the [approved product plan](docs/PRODUCT_PLAN.md), and the [UI palette](docs/PALETTE.md).

### Azure queue mode for a local search app

The public Azure Function handles GET and signed POST at `/ebay/account-deletion`. In this mode leave the standalone loopback receiver off. The Function uses the same signature verifier and writes only the hashed notification ID and hashed seller identifiers. The queue retains unprocessed messages across outages. No seller records, app data, OAuth tokens or environment files are packaged.

Build with `npm run ebay:package` using Node 24. The subscription template in `infra/main.bicep` provisions a dedicated resource group, a scale-to-zero Linux Flex Consumption Function, managed identity and standard LRS storage. Pass the local Azure user's object ID as `processorObjectId` and supply `clientId`, `clientSecret` and `verificationToken` in the secure `receiverCredentials` parameter. Use secure deployment inputs and preserve the registered token across deployments. The template outputs the exact public endpoint and queue URL. Publish only `.azure/receiver.zip` with remote build disabled.

To poll, sign in to the Azure CLI as the queue processor. Store the output queue URL in the ignored file `secrets/ebay-queue.json` as `{"url":"https://ACCOUNT.queue.core.windows.net/ebay-deletions"}`, or pass it as `EBAY_DELETION_QUEUE_URL`. Start PokéScout with the normal file backend. The app polls immediately, then every five minutes while running. A full batch schedules another poll within a second. Authentication or cleanup failures retry after a minute. Renew expired Azure CLI sign-in if the app logs a queue warning. Only the designated active installation should consume the queue. Other installations and archived copies need separate reconciliation.

Messages become invisible for ten minutes during processing. Acknowledgment follows local journal persistence and a successful cleanup scan. Redeliveries are safe. For Azure, use the output endpoint when enabling notifications in eBay and verify a real portal test after registration. The deployment alone does not subscribe the application.

### Listing expiry and cleanup

Pick analytics keep the catalog ID, estimated grade, pick flag and UTC day. Listing history is disabled even if an old environment still requests it. The aggregate search row remains the source for final pick counts. The deal audit no longer exposes marketplace IDs. Auction forecasts and PKMNPrices sales remain independent.

Listing cache reads enforce the shorter of the caller's policy and six hours, including replay. A fresh active review check cannot extend the original 24-hour cap. An unavailable offer, invalid end or reached end suppresses the affected copy immediately. A whole inventory or recording may become unavailable when a nested listing ends. No cleanup requests new provider evidence.

Schema 012 adds a bounded legacy cleanup procedure and allows shared assessments without item IDs. Drain old writers before rollout. The observation worker starts after schema setup, retries failed transactions and stops when caught up. File cleanup accompanies seller sweeps. The optional SQL cache uses separate conditional batches. Read guards apply while cleanup is pending. Cross-key end notices are process-local, so reconcile independent stores and restored backups separately. Review a staging run and aggregate row counts before production rollout.
