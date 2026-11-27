# Current-offer search

## Product behavior

Find a card compares current available offers for the requested printing by item price plus destination shipping before tax. A single suitable listing can be the best available offer found. A price below market value is not required; resale valuation belongs to Flipper.

Natural-language interpretation uses catalog evidence to suggest the card name, set, number and printing. A single confirmed catalog match continues directly to eBay when its finish is resolved. Ambiguous results require a selection; choosing a resolved card starts the search and collapses the choice panel into a summary with Change card. Unknown or multiple finishes still need resolution unless Any finish was explicitly chosen. Explicit manual criteria and optional minimum/maximum totals are preserved.

The selected-card summary shows the catalog reference image and identity alongside the requested condition and edition. Catalog artwork is not an eBay listing photo, a mint-condition guarantee or proof of the edition being sold. Edited identity fields invalidate the old reference. Missing images use a placeholder, and an unknown release year is never invented.

## Catalog sources

With a configured PKMNPrices key, fresh targeted identity lookups prefer PKMNPrices metadata and reference artwork. Existing accepted catalog evidence is reused before purchasing replacement evidence. PKMNPrices does not provide a release-year field; TCGdex can supply missing year or finish evidence, with provenance retained. A year-only query uses the catalog that can answer it rather than buying an unrelated broad name page. TCGdex also remains the fallback when the preferred catalog cannot resolve the identity.

Catalog lookups do not establish a market-value discount. PKMNPrices calls use the existing cached and accounted transport; storage and budget failures remain blocking instead of authorizing replacement work. Partial candidate pages remain ambiguous, and provider images must match their permitted reference-image host and path.

## Retrieval and comparison

- Retrieve one page of up to 200 eBay summaries; exact-card searches use price ordering.
- Refresh up to 20 listing details within a shared 60-second detail budget.
- Retain completed checks after a timeout or provider failure and clearly mark partial coverage.
- After eBay summaries and detail refreshes arrive, automatically review eligible exact-card listings in ascending quoted-total order, using at most three seller photos per listing.
- Continue past unclear or conflicting evidence instead of stopping at four listings. The review pool is bounded by the 20 refreshed detail candidates.
- Once a reviewed matching offer has active availability, destination-matched shipping and a valid in-range total, continue through remaining quotes that could tie or beat it; stop before higher quotes. A refreshed price increase can keep the search going. Unknown shipping, a different destination or unusable terms cannot establish a stopping price.
- Use refreshed item price, destination shipping, availability and inclusive price bounds when ranking.
- Treat Any condition as permission to compare different seller-stated wear levels. Show condition and damage cautions; enforce Near mint or Lightly played when selected.
- Treat Any edition as permission to compare the available editions together. Keep each seller's edition evidence visible; enforce Unlimited, 1st Edition or Shadowless when selected. Contradictory edition evidence still needs review.

The recommendation is the lowest supported total among the comparable offers checked. Adaptive stopping compares the checked listing quotes; it does not establish exhaustive coverage of eBay or guarantee that an unreviewed listing will never change price. Unrefreshed rows remain candidates. Unknown identity, contradictory evidence, special printing, availability and unquoted delivery can prevent a supported recommendation. A provider or budget error stops further automatic reviews while retaining completed results.

## AI evidence and details

The model extracts card evidence without seeing the identity the user hopes to find; the server compares the observations with the captured search criteria. Answers identify the source as a numbered photo, title quotation or seller-specific field. Supported answers replace corresponding missing-metadata questions while original gaps remain available in the details panel.

Clicking a listing title, image or View listing details opens its gallery and seller facts. How this match was checked groups the supporting evidence without repeating competing status labels. Cautions and conflicts remain visible. A possible stock photo remains a visible caveat and does not alone contradict the printing. Photo evidence cannot authenticate a card, establish its condition or prove which copy will arrive.

Search and review stages, elapsed time, stop controls and completion are visible. Stopping prevents another queued review from starting; an accepted paid response still settles and is saved. Partial results remain usable.

## Provider and storage safeguards

Reviews use existing persistent accounting and cached responses. Identical accepted AI evidence is reused rather than regenerated after a local validation failure or cancellation. Preserve storage ownership, budgets, reservations and task claims when changing an installation.

Photos are fetched server-side from HTTPS eBay image hosts with no redirects, a maximum of three distinct images and a four-MiB limit per image. Seller content is evidence, not application instructions. Responses are validated before affecting comparison.

## Verification

Regression coverage includes unique versus ambiguous catalog matches, reference-image validation, stale artwork after identity edits, a qualifying offer beyond the fourth review, refreshed price increases, tied quotes, invalid stopping terms, cancellation, provider failure and the 20-detail ceiling. Provider calls are mocked for these checks.

The November 27 refinement passed TypeScript checks, a production build and 276 isolated tests with one optional SQL integration test skipped. Browser checks covered phone (390px), tablet (768px) and desktop layouts, one-click card selection, catalog artwork and its missing-image state, stale reference removal, automatic review, cancellation, provider errors, unresolved condition, conflicting evidence, expanded details and keyboard focus. No horizontal overflow was observed in the checked responsive states.

A live PKMNPrices Mewtwo lookup established the card and restored its reference image from accepted cached metadata. Explicit Unlimited filtering excludes a separately labelled Shadowless record. A saved AI response with a valid seller quotation and a redundant unreadable flag now reconciles without regeneration; photo conflicts and cautions remain blocking evidence. Other unusable accepted responses produce an unconfirmed, ineligible listing so the queue can continue, while provider and accounting failures still stop work. Real search latency varies; the bounded detail phase preserves completed results when refreshes run slowly. Screen-reader, physical-touch and Core Web Vitals measurements remain follow-up work.

The live Mewtwo comparison continued through seven automatic reviews and selected a supported offer. It disclosed partial coverage after 200 summaries and 12 detail checks reached the refresh deadline. Generic card-back names and back-only foil claims cannot establish a card-name or finish conflict; those unsupported readings remain unconfirmed.
