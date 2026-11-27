# Pokescout product plan

**Approved direction - implementation in progress**
Saved November 27, 2026. This is the durable product roadmap, not a claim that the planned features are complete. The private main-branch checkpoint before this work is `0def122`. Update implementation status and evidence as each phase lands.

## 1. Product direction and current baseline

### The job to be done

Find the best current eBay offer for the card the person intended, with enough photos and evidence to make a confident choice. “Find a deal” means the best current matching offer found, including item price and destination shipping before tax. It does not require a below-market price. One eligible listing can be the best available offer. Below-market value, grading economics and resale profit belong to the later Flipper workflow.

People can describe a card naturally, correct the interpreted identity, choose an edition and condition, and set optional minimum and maximum totals. A clear match should proceed without an unnecessary confirmation click. Catalog artwork is a reference for recognition; it is separate from the seller's actual photos and never promises the offered copy is mint.

### What works now

- PKMNPrices is the preferred configured catalog source, with accepted evidence reused and TCGdex available for fallback or missing metadata.
- Search retrieves up to 200 eBay summaries, then refreshes up to 20 listing details within the current shared 60-second deadline.
- Automatic identity reviews work through eligible candidates by quoted total, continue past uncertain results, and stop when remaining checked quotes cannot improve the supported offer.
- A review currently reads at most three seller photos. This is an analysis limit, not the intended gallery limit.
- Invalid accepted AI evidence becomes an unconfirmed, ineligible listing. Provider, storage and accounting failures still stop further work while preserving completed results.
- The current model is `gpt-5.4-mini`. No stronger model has yet been validated for this workflow.

The November 27 live Mewtwo check reached seven automatic reviews and found a supported $26 offer. Coverage was partial: 200 summaries and 12 detail attempts before the deadline. The old counter did not distinguish attempts from completed refreshes; correcting that is part of this work. This is a dated acceptance example, not a standing price or exhaustive eBay search.

### Problems this next phase must solve

The gallery is coupled too closely to the small AI image sample. Repeated detail/image work and sequential waits make a search feel slower than it needs to be. Counts need to distinguish discovered listings, refreshed details and completed AI analyses. Identity review is not yet a reliable condition assessment. The interface should show useful conclusions first and let people open the evidence when needed.

Keep the established purple/lavender palette, clear hierarchy, readable photos and progressive disclosure. Do not redesign the whole application while fixing these behaviors.

## 2. Next release: complete photos and faster feedback

### Full listing gallery, independent of AI

Opening a listing must show every distinct seller image available through the listing data, including front, back, corners, edges, surfaces and slab labels when supplied. Fetch the gallery independently of whether AI ran, failed, stopped or used only a subset. Preserve seller order, deduplicate equivalent image URLs, and use the best available source resolution without inventing unseen detail.

Provide thumbnails, a clear selected image, previous/next navigation, image count, and an accessible enlarged view. Lazy-load secondary images and reserve image space to avoid layout shifts. A missing image needs a local retry/error state; it must not erase the listing or block the remaining gallery. Keyboard focus, Escape, phone swiping or equivalent touch controls, and 44px targets must work. Use server-validated eBay image URLs and keep existing fetch safety controls. eBay Browse is the source of current listing details.[1]

### Reuse work and parallelize safely

Reuse already-refreshed listing details and already-downloaded photo bytes within a search. Coalesce identical concurrent requests so opening a panel and reviewing the same listing do not duplicate provider work. Reuse requires matching listing identity, photo/content version, freshness and shipping destination; a stale quote cannot become current simply because its photos are cached.

The next retrieval contract is two bounded eBay queries, up to 400 unique summaries and 40 detail attempts using four workers, retaining the shared 60-second detail deadline. Report completed details separately from attempts; these ceilings do not promise that every attempt finishes.

Start independent detail, image and analysis work concurrently within explicit limits. The proposed starting AI-review limit is **four in flight per search and eight globally**. These are initial tunable limits, not promises or an invitation to bypass provider quotas. Measure latency, rate limits, memory and spending before raising them. Preserve fairness across searches and stop scheduling new work when stopped or when the bounded review plan is complete. Do not stop at the cheapest acceptable copy before reviewing higher-priced candidates that could offer meaningfully better condition. Already-accepted work must still settle and save.

### Progress that explains what is happening

Show a stable search stage, immediate pending feedback, elapsed time, and useful results as they arrive. Keep separate counts for summaries found, unique details refreshed, AI reviews completed, and unresolved/failed reviews. A batch starting is not a completed review. A cache hit can complete an analysis, but it is not a new provider request. Final states must clearly say complete, partial, stopped or failed and retain usable results.

The initial goal is to reduce redundant requests and time to the first usable result, not claim a fixed search time before measurement. Capture stage timings and compare cold searches with warm-cache repeats.

## 3. Condition analysis and recommendation quality

### Separate identity from condition

Keep the identity check: exact name, collector number including denominator, set, language, finish, edition and stated slab grade. Add a separate photo-based condition assessment for the actual listing. Examine visible centering, corners, edges, surface wear, scratches, creases and damage; keep seller-stated condition separate from the AI conclusion.

Use the compact labels **AI condition** and **AI estimated grade**. Show a single estimated grade when the available evidence supports one, with the visible reasons and uncertainty in details. Keep confidence information internal or in expanded evidence; do not put confidence percentages on the default listing card. It is an AI estimate, not a certified PSA grade. If the front, back or relevant detail is missing, obscured or too soft to judge, show “Not enough photo detail” instead of inventing a grade. A generic card back cannot identify the card or establish the front's foil finish.

Avoid repeated disclaimer banners. Put one clear explanation in About and keep the local AI labels visible. Put material concerns beside the listing where they affect the decision. Never imply that a photo establishes authenticity, the exact unseen surface, or the copy that will arrive.

### Review automatically; deepen deliberately

The ordinary search should automatically assess promising listings without requiring a click on every card. The initial analysis may use up to six views spread across the available photos. A complete gallery does not require sending every image to the model on every search.

Add an optional **Deep dive** as an explicit user action for a fuller photo and condition workup. The initial contract allows up to 24 usable photos within a 20 MiB raw-image payload limit. Show reviewed versus available image counts; never imply every photo was reviewed when a limit or failed image prevents it. Reuse existing findings rather than pay to repeat them. Deeper matched sales evidence and listing chat come later. Any future credit cost must be shown before starting; chat must answer from saved listing evidence and acknowledge gaps.

### Rank comparable offers

Present up to three reviewed options that make price and visible condition tradeoffs clear when three qualified offers exist: for example, a cheaper copy and a cleaner copy. Do not manufacture three by promoting uncertain identity, unknown delivery or conflicting evidence. Show fewer with an honest coverage explanation when necessary. Explain why each option is useful and why it is ordered there; cheapest alone does not establish the best condition/price choice. Never silently change the user's filters. Full monetary valuation comes later.

Outlier handling must be relative to the exact card, printing, condition and grading category. Do not impose an arbitrary universal $10,000 cutoff. Separate exceptional asking prices, wrong variants and unsupported comps from ordinary offers, and retain the reason. “Any condition” permits differing wear; it does not make wear irrelevant or relax identity checks.

## 4. Shared evidence, private searches and billing

### Cache the listing analysis, not the card name

Reusable public analysis belongs to a specific listing and a version of its evidence. Build its identity from the provider/listing ID, relevant title and specifics, actual photo content or stable fingerprints, analysis scope, model/prompt/schema version, and condition-evidence hash. A second copy of the same Mewtwo is a different physical card and must not inherit the first copy's condition or grade estimate.

Keep durable public listing observations separate from a user's private query, budget, shipping destination, saved searches, chat and billing. Shared evidence may describe the listing independently; eligibility and ranking must be recomputed against each user's criteria. Fresh price, availability and destination shipping remain separately refreshed terms, not permanent attributes of an old AI result.

Changed photos, materially changed seller details or a new analysis version invalidate the relevant cached analysis. Avoid duplicate work with shared in-flight claims. Preserve accepted output, accounting records and existing spending controls across restarts, cancellation and validation failure. A storage failure is not permission to regenerate paid evidence. Review retention and permitted reuse against each source's terms before exposing shared records to additional users.

### Equal customer price for equal analysis

The approved commercial preference is to charge the same customer price for the same analysis product whether the result is freshly generated or reused. Represent that as **analysis credits** or clearly defined **token-equivalent units**, separate from actual provider usage. A cache hit does not consume new provider tokens and must never be reported as if it did.

Maintain two distinct records: actual provider requests, tokens and cost for operations; customer analysis entitlement and credit charges for the product. Define the billable event, scope, repeat-request behavior, cancellation treatment and refund policy before charging anyone. Use idempotent charge records so concurrent clicks or retries cannot double-charge.

No customer billing is implemented by this phase. Pricing, credit-pack sizes and payment integration remain later decisions. The current work prepares a clean evidence and accounting boundary, preserves continuity, and measures the real cost of the experience.

### Simple presentation

Listing cards prioritize seller photos, total cost, condition and the main result. Put raw observations, source quotations and technical details under “How this match was checked.” Show a single consistent outcome rather than “review complete” next to a competing warning. Keep important conflicts visible and make every listing openable even when its analysis is incomplete.

## 5. Pricing evidence, providers and later work

### Use the existing sources intelligently

Continue with the already-paid PKMNPrices integration before buying redundant data. Its sold-listing endpoint supports graded/ungraded filtering, exact grader and grade filters, named grade tiers and source attribution. Respect per-row currency and distinguish exact attribution from shared or unknown attribution. Preserve corrections when reusing stored comps.[2] A TCGplayer source may be added later through a vetted adapter after checking access, permitted use, coverage, identity mapping and cost; it is not a prerequisite for the current gallery work.

Retain the existing PriceCharting research path. The user states that permission to scrape has been obtained; record that instruction without treating external redistribution rights as independently verified. Use low-rate requests, caching and backoff. Do not add stealth, access-control bypasses or attempts to evade blocking. Record source, timestamp and product identity with each observation. PriceCharting's documented API/CSV covers current values, not historical sales; its documentation requires a commercial agreement for sharing those data with app users.[3] Confirm the scope of the user's agreement before commercial redistribution.

### Do not confuse a grade bucket with an exact comp

On November 27, the Base Set Blastoise page displayed **$357.50 for Grade 8** and approximately **two sales per day**. A November 9 row showed **$442.58** for a PSA 8 sale. These are different observations, not interchangeable prices. The displayed bucket includes mixed grading evidence; the page also showed CGC 8.5 rows. It is not a pure PSA 8 series and is not a raw-card value.[4]

PriceCharting's methodology describes Grade 8 as including PSA or BGS 8 and 8.5.[5] Keep aggregate buckets labeled as such, and validate individual comps by exact identity, printing, grader, grade, qualifier, date, currency and sale terms before estimating a particular card's value. Never convert “AI estimated grade 8” into a guaranteed PSA 8 resale price.

### Roadmap after the core experience

1. **Current release:** full gallery, shared listing-analysis cache, bounded parallel work, honest counts, AI condition and one estimated grade when supported, up to three reviewed options, optional Deep dive and measured performance.
2. **Next:** validate condition quality against representative examples and harden shared listing evidence for multiple users.
3. **Later:** listing chat, stronger-model comparison where evidence justifies the cost, deeper matched sales research and additional vetted data adapters.
4. **Separate commercial phase:** customer credits, equal cached/live product pricing, permissions for multi-user data reuse and billing operations.
5. **Separate Flipper phase:** raw purchase value, grading fees and risk, shipping, taxes, marketplace fees, realistic sale outcomes and after-cost profit. Do not mix that estimate into the current-offer definition.

These are sequencing commitments, not claims of completed implementation. Keep future features out of the current screen unless they help a person make a present decision.

## 6. Delivery gates and acceptance checks

### Required functional evidence

- A listing with more than three images exposes its complete available gallery when AI succeeds, fails, is stopped or never starts. Deduplication, enlargement, loading and missing-image recovery work.
- Duplicate concurrent requests share one fetch/analysis; changed photos or a different listing cannot reuse a stale condition result. Different users' queries, shipping and billing remain private.
- Parallel workers obey per-search/global limits, stop scheduling promptly, preserve accepted accounting and do not lose out-of-order results. A cheaper acceptable copy does not prematurely end review of higher-priced candidates with better visible condition.
- Counts agree with unique completed work under cache hits, retries, errors, cancellation and partial deadlines. Search and review completion remain distinguishable.
- Unknown shipping, wrong editions, stock-photo caveats, unavailable offers, invalid model output and inadequate condition photos produce the correct non-misleading states.
- Three recommendations appear only when three qualify. Inclusive price bounds and exact card identity remain enforced; outlier logic does not discard legitimate expensive printings by a fixed dollar cap.
- AI condition/grade labels distinguish estimates from seller facts. Missing evidence never produces a fabricated grade. The existing model is compared against representative evidence before a stronger-model default is considered.

### UX, performance and release evidence

Run isolated unit/integration tests, TypeScript checks and a production build. Then inspect actual phone, tablet and desktop layouts, including expanded galleries, long titles, missing images, loading, stopped searches, provider failures and keyboard focus. Verify touch-sized controls, no horizontal overflow, reduced motion, readable contrast and one clear primary action. A build alone is insufficient.

Record time to first listings, first supported recommendation, gallery readiness and completed search, plus cache-hit rate and actual provider usage. Compare cold and warm runs. Measure Core Web Vitals and test representative slower connections rather than claim performance from one local run. Record unresolved accessibility or physical-device limits explicitly.

Keep credentials, environment files and private account state out of source and artifacts. Preserve the existing spending ledger and accepted evidence; do not create a fresh ledger to bypass limits. Use bounded live checks only after mocks pass. Save coherent commits and keep the private repository's main branch current with verified work. No purchases, bids, offers or seller messages are part of this plan.

### Status and source notes

The plan is approved; implementation is in progress. This document and its PDF are planning artifacts. Update them when the user changes direction and record actual release evidence in `docs/CARD_SEARCH.md`. The UI palette remains in `docs/PALETTE.md`.

Official sources checked November 27, 2026; price examples are dated observations:

[1] [eBay Browse API](https://developer.ebay.com/develop/api/buy/browse_api) - listing discovery and details.

[2] [PKMNPrices eBay sold listings](https://www.pkmnprices.com/docs/ebay-listings) - filtering, attribution, currencies and correction handling.

[3] [PriceCharting API documentation](https://www.pricecharting.com/api-documentation) - coverage, caching, limits and commercial use.

[4] [PriceCharting: Base Set Blastoise #2](https://www.pricecharting.com/game/pokemon-base-set/blastoise-2) - the dated bucket and individual-sale example.

[5] [PriceCharting methodology](https://www.pricecharting.com/page/methodology) - graded price-bucket definitions.
