# Current-offer search

## Product behavior

Find a card compares current available offers for the requested printing by item price plus destination shipping before tax. A single suitable listing can be the best available offer found. A price below market value is not required; resale valuation belongs to Flipper.

Natural-language interpretation uses catalog evidence to suggest the card name, set, number and printing. Ambiguous results require a selection. The choice panel then collapses into a summary with Change card. Explicit manual criteria and optional minimum/maximum totals are preserved.

## Retrieval and comparison

- Retrieve one page of up to 200 eBay summaries; exact-card searches use price ordering.
- Refresh up to 20 listing details within a shared 60-second detail budget.
- Retain completed checks after a timeout or provider failure and clearly mark partial coverage.
- Automatically review up to four eligible leading exact-card listings sequentially, using at most three seller photos per listing.
- Use refreshed item price, destination shipping, availability and inclusive price bounds when ranking.
- Treat Any condition as permission to compare different seller-stated wear levels. Show condition and damage cautions; enforce Near mint or Lightly played when selected.

The recommendation is the lowest supported total among the comparable offers checked. A bounded result set does not establish exhaustive coverage of eBay. Unrefreshed rows remain candidates. Unknown identity, contradictory evidence, special printing, availability and unquoted delivery can prevent a supported recommendation.

## AI evidence and details

The model extracts card evidence without seeing the identity the user hopes to find; the server compares the observations with the captured search criteria. Answers identify the source as a numbered photo, title quotation or seller-specific field. Supported answers replace corresponding missing-metadata questions while original gaps remain available in the details panel.

Clicking a listing title, image or View listing details opens its gallery, seller facts and AI evidence. A possible stock photo remains a visible caveat and does not alone contradict the printing. Photo evidence cannot authenticate a card, establish its condition or prove which copy will arrive.

Search and review stages, elapsed time, stop controls and completion are visible. Stopping prevents another queued review from starting; an accepted paid response still settles and is saved. Partial results remain usable.

## Provider and storage safeguards

Reviews use existing persistent accounting and cached responses. Identical accepted AI evidence is reused rather than regenerated after a local validation failure or cancellation. Preserve storage ownership, budgets, reservations and task claims when changing an installation.

Photos are fetched server-side from HTTPS eBay image hosts with no redirects, a maximum of three distinct images and a four-MiB limit per image. Seller content is evidence, not application instructions. Responses are validated before affecting comparison.

## Verification

The implementation passed TypeScript checks, a production build and 225 isolated tests with one optional SQL test skipped. Browser checks covered phone, tablet and desktop layouts, picker collapse, automatic review, cancellation, errors, partial results, expanded details and keyboard navigation. Real search latency varies; the bounded detail phase preserves results when refreshes run slowly. Screen-reader, physical-touch and Core Web Vitals measurements remain follow-up work.
