# Current-offer search

## Product behavior

Find a card compares current available offers for the requested printing by item price plus destination shipping before tax. A single suitable listing can be the best available offer found. A price below market value is not required; resale valuation belongs to Flipper.

Natural-language interpretation uses catalog evidence to suggest the card name, set, number and printing. A single confirmed catalog match continues directly to eBay when its finish is resolved. Ambiguous results require a selection; choosing a resolved card starts the search and collapses the choice panel into a summary with Change card. Unknown or multiple finishes still need resolution unless Any finish was explicitly chosen. Explicit manual criteria and optional minimum/maximum totals are preserved.

The selected-card summary shows the catalog reference image and identity alongside the requested condition and edition. Catalog artwork is not an eBay listing photo, a mint-condition guarantee or proof of the edition being sold. Edited identity fields invalidate the old reference. Missing images use a placeholder, and an unknown release year is never invented.

## Catalog sources

With a configured PKMNPrices key, fresh targeted identity lookups prefer PKMNPrices metadata and reference artwork. Existing accepted catalog evidence is reused before purchasing replacement evidence. PKMNPrices does not provide a release-year field; TCGdex can supply missing year or finish evidence, with provenance retained. A year-only query uses the catalog that can answer it rather than buying an unrelated broad name page. TCGdex also remains the fallback when the preferred catalog cannot resolve the identity.

Catalog lookups do not establish a market-value discount. PKMNPrices calls use the existing cached and accounted transport; storage and budget failures remain blocking instead of authorizing replacement work. Partial candidate pages remain ambiguous, and provider images must match their permitted reference-image host and path.

## Retrieval and comparison

- Exact-card searches run two bounded eBay queries: a price-ordered query and a relevance query with fewer metadata constraints. Deduplicate up to 400 summaries. Broad discovery retains one 200-summary query.
- Attempt up to 40 listing-detail refreshes across price and relevance ranges, using four workers within a shared 60-second detail budget. Report attempts separately from completed responses.
- Retain completed checks after a timeout or provider failure and clearly mark partial coverage.
- After summaries and details arrive, mix lower quoted totals with condition-relevant candidates and review up to 40 eligible listings with four review workers. A server-process limit allows eight structured AI dispatches at once.
- Initial reviews select up to six distinct views spread across the available photos. Optional Deep dive reviews select up to 24 usable images; neither limit restricts the gallery.
- Continue past unclear or conflicting evidence. Do not stop at the first cheap supported offer: a higher-priced copy may have better visible condition. Stop/cancel and provider-budget failures still stop assigning new work.
- Use refreshed item price, destination shipping, availability and inclusive price bounds when ranking.
- Treat Any condition as permission to compare different seller-stated wear levels. Show condition and damage cautions; enforce Near mint or Lightly played when selected.
- Treat Any edition as permission to compare the available editions together. Keep each seller's edition evidence visible; enforce Unlimited, 1st Edition or Shadowless when selected. Contradictory edition evidence still needs review.

Up to three recommendations show useful price/condition alternatives. They come from reviewed offers with complete supported evidence, active availability, a fresh destination-matched total, matching source fingerprints and applicable price bounds. Supported condition evidence can inform a recommendation even when a numerical grade is unavailable; the required photo coverage must still be adequate. A more expensive copy earns priority when its assessed condition is better; same-quality alternatives can fill remaining positions. Labels distinguish Lowest reviewed total, Cleaner copy, Highest AI estimated grade and Reviewed option. The app shows fewer than three when fewer qualify and never highlights an unreviewed lowest-priced candidate as a recommendation.

Results cover a sample of eBay, not its complete inventory. Unknown identity, contradictory evidence, special printing, insufficient condition evidence, availability and unquoted delivery can prevent a recommendation. Provider or budget failures stop further automatic work while preserving completed results. Fresh offer checks remain separate from reusable image analysis.

## AI evidence and details

The model extracts card evidence without seeing the identity the user hopes to find; the server compares observations with the captured search criteria. Answers identify numbered photos, title quotations or seller-specific fields. Supported answers replace corresponding missing-metadata questions. How this match was checked preserves grouped evidence without a duplicate dump of old seller-data gaps.

Clicking a listing title, image or View listing details opens the full available seller gallery and seller facts. Gallery fetching is independent of whether AI succeeded, failed, stopped or ran at all. Equivalent image URLs are deduplicated without inventing a larger URL; the largest supplied equivalent source is retained. Thumbnails, previous/next controls, an enlarged modal, zoom/pan, original-image links and local photo retry are available. The modal supports arrow keys, Escape, focus return and touch-sized controls.

Separate AI condition and AI estimated grade fields describe the actual-copy photo evidence. The model considers front, back, corners, edges, surface and centering. Missing or conflicting views, stock-photo uncertainty and unsupported numerical judgments remain unknown instead of receiving a forced grade. Conditions and defects are available in expanded details, without confidence percentages on the default card. A single About explanation distinguishes these estimates from certification; material listing concerns remain local and visible.

Deep dive is an explicit action inside the gallery. It keeps the previous result visible while more photos are inspected and reports inspected versus available image counts. A failed or oversized image cannot justify an “all photos reviewed” claim. Condition estimates do not authenticate a card or establish unseen detail. Generic card-back names and back-only foil claims are rejected as unsupported evidence rather than treated as a different card identity.

Search and review stages, elapsed time, stop controls and completion are visible. Stopping prevents another queued review from starting; an accepted paid response still settles and is saved. Partial results remain usable.

## Provider and storage safeguards

Reviews use existing persistent accounting and cached responses. Public analysis is keyed by listing identity, seller evidence, actual image content, analysis mode and the model/prompt/schema request. It excludes the user's private query, shipping destination and search-specific telemetry. The same physical listing and evidence can reuse accepted analysis across searches; another copy of the same card cannot inherit its condition assessment. The current shared cache operates within the configured installation; this is not a completed multi-tenant billing product.

Identical accepted output is reused rather than regenerated after local validation failure or cancellation. Unusable accepted evidence returns an unconfirmed result and allows the queue to continue. Storage, provider and accounting failures remain blocking. Preserve storage ownership, budgets, reservations and task claims when changing an installation. Actual provider usage remains distinct from any future customer analysis-credit accounting; no customer billing is implemented here.

Server-side image loading accepts HTTPS eBay image hosts without redirects, limits each image to four MiB and the analysis payload to 20 MiB, and tolerates individual unusable photos. Initial and Deep dive sampling caps are six and 24. A bounded short-lived image-byte cache and shared in-flight work reduce duplicate downloads for unchanged evidence. Seller content remains evidence rather than application instructions. Responses are validated before comparison, and a changed source fingerprint invalidates the old condition result.

## Remaining roadmap work

Listing chat, customer billing/credit packs, fully commercial multi-user data reuse, monetary card valuation, identity-relative price-outlier filtering and Flipper after-cost profit estimates remain unimplemented. There is no universal $10,000 price cutoff. The stronger-model comparison has not established a replacement for the current default. See the approved [product plan](PRODUCT_PLAN.md) for sequencing and provider-use decisions.

## Verification

Regression coverage includes catalog ambiguity and stale artwork, bounded query/detail pools, cancellation and provider failure, image sampling and cache behavior, shared public analysis, condition coverage, fresh-offer fingerprints, and ranking of reviewed price/condition alternatives. Provider calls are mocked for these checks.

The latest November 27 automated checkpoint passed TypeScript checks, a production build and 301 isolated tests, with one optional SQL integration test skipped. An additional backend regression is being verified separately; it is not included in that total yet.

The current browser checks verified the enlarged gallery at desktop 1265x720: Fit shows the whole card, next-photo navigation and zoom work, and Escape closes the modal and restores focus. Deep dive keeps the expanded listing panel stable and retains the prior report during processing. Cancelling a search or a Deep dive retains the gallery; provider errors retain partial offers. The deliberately failed image shows its local retry state. The phone modal at 390x844 and tablet cards at 768x1024 showed no horizontal overflow, and no JavaScript errors were observed in the checked states. Keyboard panning is implemented; physical-touch, screen-reader and Core Web Vitals validation remain follow-up work.

A live PKMNPrices Mewtwo lookup established the card and restored its reference image from accepted cached metadata. Explicit Unlimited filtering excludes a separately labelled Shadowless record. A saved AI response with a valid seller quotation and a redundant unreadable flag now reconciles without regeneration; photo conflicts and cautions remain blocking evidence. Other unusable accepted responses produce an unconfirmed, ineligible listing so the queue can continue, while provider and accounting failures still stop work. Real search latency varies; the bounded detail phase preserves completed results when refreshes run slowly. Screen-reader, physical-touch and Core Web Vitals measurements remain follow-up work.

The preceding live Mewtwo comparison continued through seven automatic reviews and selected a supported offer. Its old counter reported 12 detail attempts after 200 summaries; it did not establish 12 completed refreshes. The new counters distinguish those states.

The new bounded live eBay retrieval check returned 339 unique summaries across two queries and completed all 40 attempted detail refreshes in 31.6 seconds. Four initial photo reviews ran in parallel; the slowest completed in 25.6 seconds. These are measured samples, not promised latency or an end-to-end search benchmark. The supplied listing 920164622828 exposed ten seller photos, while its API availability state was unavailable; a gallery is not proof that an offer can still be purchased.

A separate live Deep dive inspected eight of eight available photos on an active listing. It returned a complete likely match, an AI condition estimate of Lightly played and an AI estimated grade of 5/10. The generation took 16.3 seconds. Repeating the same analysis returned the accepted cached result in 1.409 seconds, with no additional committed or settled provider spend and no additional provider attempts. A separate final offer refresh confirmed active availability and a $106.44 total with the same evidence fingerprint. These are November 27 acceptance observations, not a current price promise or a professionally calibrated grade.

The updated offline browser preview includes invented $22/$29/$48 options with distinct condition estimates, three public example photos plus a deliberately unavailable image host, a summary row that loads details on expansion, matching review/offer fingerprints, and initial/Deep dive responses. Six isolated gallery/listing render checks passed. Local endpoint checks confirmed complete versus summary galleries, reviewed/available counts and matching fingerprints without AI or listing API calls. The unavailable-host fixture replaced an earlier missing-path fixture because eBay returned a successful placeholder for that path; its retry state was then verified in the browser.

Live AI condition and estimated-grade accuracy has not been calibrated against professional grading or a representative labeled dataset. Successful rendering, request completion and one plausible result do not establish that accuracy. Physical-touch, screen-reader and Core Web Vitals measurements also remain unverified.
