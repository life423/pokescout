# Pokescout product plan

**Approved direction - implementation in progress**
Saved November 27, 2026. This is the durable product roadmap, not a claim that the planned features are complete. The private main-branch checkpoint before this work is `0def122`. Update implementation status and evidence as each phase lands.

**Latest implemented workflow:** three automatic AI stages—identity, condition, then deal comparison—with listing chat retained and no optional Deep dive or extra review click. This supersedes the earlier optional-review design. The requested live Blastoise acceptance completed before publication; measured results and remaining validation limits are in [CARD_SEARCH.md](CARD_SEARCH.md).

**Latest evidence decision:** readable, agreeing seller photos can resolve incorrect seller identity text. Keep the wanted photographed card even when the title or item specifics have the wrong name, number, set, language, finish, edition, grader or grade. Retain those seller corrections for explanation; do not let the same corrected field disqualify the card again during condition review, refreshed terms, chat or final deal selection. Actual conflicting photos, wrong photographed cards/releases, structural lots/variations/proxies, material damage and unavailable offers remain safeguards. eBay remains authoritative for current item price, destination shipping and availability. Release year requires catalog evidence for the photographed printing; the printed copyright line alone is not the release year.

The user also approved one automatic stronger identity reading for genuinely unresolved visual evidence. It uses all usable full-resolution supplied photos, the same configured model (`gpt-5.4-mini` by default), medium reasoning and a 12,288-output-token ceiling. Ordinary requests use reasoning none. This is a distinct cached analysis task, preserving the original accepted output and accounting, and is not a retry of an established wrong card or reprint. It ran in live Blastoise acceptance, including identifying a reprint left unresolved by the first reading. A different stronger-model default and general accuracy claims require further evaluation.

## 1. Product direction and current baseline

### The job to be done

Find the best current eBay offer for the card the person intended, with enough photos and evidence to make a confident choice. “Find a deal” means the best current matching offer found, including item price and destination shipping before tax. It does not require a below-market price. One eligible listing can be the best available offer. Below-market value, grading economics and resale profit belong to the later Flipper workflow.

People can describe a card naturally, correct the interpreted identity, choose an edition and condition, and set optional minimum and maximum totals. A clear match should proceed without an unnecessary confirmation click. Catalog artwork is a reference for recognition; it is separate from the seller's actual photos and never promises the offered copy is mint.

Every submitted description requires AI interpretation before catalog resolution, including a single Pokémon name. No word-count shortcut may bypass this stage. Reuse accepted interpretations for unchanged input and retain a user's explicit catalog choice. On November 27, the letters-only shortcut incorrectly treated “Ampharos Aquapolis” as a complete card name, skipping useful catalog resolution and its reference artwork; this behavior is rejected.

When readable photos correct seller identity, show a neutral note naming the affected fields, with “Identified in photos” and “Seller listed” details. Recommendation wording uses condition and supported grades rather than “cleaner.” A stronger successful identity analysis of unchanged photos takes precedence over earlier weaker uncertainty; genuine conflicting photo evidence still needs resolution.

Matching the requested card stays an internal eligibility requirement. Do not display a success banner merely for finding a matching card; prominent labels identify recommended deals and material concerns. Condition-quality calibration remains a follow-up: the user flagged visible holo scratches in a preview example. That example's condition text was scripted fixture content, so it cannot establish live-model accuracy.

### Baseline before the November 27 implementation phases

- PKMNPrices is the preferred configured catalog source, with accepted evidence reused and TCGdex available for fallback or missing metadata.
- At that baseline, search retrieved up to 200 eBay summaries and attempted up to 20 listing-detail refreshes within a shared 60-second deadline.
- Automatic identity reviews then worked through candidates by quoted total and stopped when the remaining checked quotes could not improve the supported offer. The current quality-for-money workflow supersedes that early-stop behavior.
- The earlier review read at most three seller photos. That historical analysis cap was never the intended gallery limit.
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

The user-authorized speed correction is limited to trusted interactive card-search routes: omit soft account pacing, but retain every per-call reservation, original search attribution, hard daily quota and its 10% reserve. Automation stays paced. A live diagnostic showed the soft policy imposing roughly 17-second spacing after 58 recent requests despite 4,047 spendable calls above the reserve; this is an application pacing issue, not an eBay hard-quota rejection. Server-owned route context controls the exception, not client input. The existing two-query, 40-detail and four-worker bounds remain; post-change live timing still needs verification.

Start independent detail, image and analysis work concurrently within explicit limits. The proposed starting AI-review limit is **four in flight per search and eight globally**. These are initial tunable limits, not promises or an invitation to bypass provider quotas. Measure latency, rate limits, memory and spending before raising them. Preserve fairness across searches and stop scheduling new work when stopped or when the bounded review plan is complete. Do not stop at the cheapest acceptable copy before reviewing higher-priced candidates that could offer meaningfully better condition. Already-accepted work must still settle and save.

### Progress that explains what is happening

Show a stable search stage, immediate pending feedback, elapsed time, and useful results as they arrive. Keep separate counts for summaries found, unique details refreshed, AI reviews completed, and unresolved/failed reviews. A batch starting is not a completed review. A cache hit can complete an analysis, but it is not a new provider request. Final states must clearly say complete, partial, stopped or failed and retain usable results.

The initial goal is to reduce redundant requests and time to the first usable result, not claim a fixed search time before measurement. Capture stage timings and compare cold searches with warm-cache repeats.

## 3. Condition analysis and recommendation quality

### Separate identity from condition

Use separate AI requests and saved results for identity and condition. First confirm exact name, collector number including denominator, set, language, finish, release, edition and stated slab grade. Then automatically assess the actual copy's condition for promising matching listings. Finally compare supported quality and delivered price. Examine visible centering, corners, edges, surface wear, scratches, creases and damage; keep seller-stated condition separate from the AI conclusion. Reuse unchanged accepted identity evidence during the automatic condition pass; additional views or changed seller evidence can require a renewed identity check. A failed condition request cannot erase a valid saved identity or prior assessment of unchanged evidence.

Use the compact labels **AI condition** and **AI estimated grade**. Every recommended ungraded copy must have one supported numeric estimate. With useful seller photos, request the best-supported integer estimate, rather than reflexively withholding it because photos cannot establish a professional grade. Show the visible reasons beside their photo evidence. Keep confidence information internal or in expanded evidence; do not put confidence percentages on the default listing card. It is an AI estimate, not a certified PSA or CGC grade. A copy with genuinely unusable evidence remains in other listings and cannot become a recommended deal. The desired 1–2% rejection rate is an evaluation hypothesis, not a quota to enforce by inventing grades. A generic card back cannot identify the card or establish the front's foil finish.

Avoid repeated disclaimer banners. Put one clear explanation in About and keep the local AI labels visible. Put material concerns beside the listing where they affect the decision. Never imply that a photo establishes authenticity, the exact unseen surface, or the copy that will arrive.

### Three automatic stages

The ordinary search performs the required work without a click on every card:

1. **Confirm the card.** Screen identity and printing across up to 40 eligible listings, using up to six representative views per initial reading. This stage does not estimate condition or a numerical raw-card grade. Missing photo proof needs targeted evidence; seller labels cannot silently replace actual front identity. A still-unresolved reading can receive one distinct full-photo, stronger-reasoning escalation automatically. Confirmed photographic conflicts cannot be retried into a desired answer.
2. **Assess condition.** Automatically review a diverse pool of up to 12 promising copies. Include eight price-band representatives before filling remaining slots with supported quality or seller/photo cues, so neither cheap cards nor expensive claims crowd out the middle. Attempt every distinct supplied photo within the 20 MiB raw-image payload and defensive 100-image ceiling. Require a supported numerical grade and complete coverage for every recommended raw copy.
3. **Choose the deals.** Refresh current terms and let the final AI comparison select Best overall deal and distinct useful alternatives. The model compares supported quality for the money, not simply the lowest total or a price divided by grade.

Do not show a separate Deep dive control or require a second review action to complete this flow. Show reviewed versus available image counts; never imply every photo was reviewed when a limit or failed image prevents it. Reuse accepted findings rather than pay to repeat identical work. **Ask about this card** stays inside the listing, using its private saved evidence and clickable inline photo citations. Chat explains available evidence; it is not a hidden additional assessment stage. Any future credit cost must be shown before starting; chat must acknowledge gaps.

### Rank comparable offers

Present up to three useful deals ordered by the final AI comparison of supported quality, delivered price, seller information and photo evidence. The first is **Best overall deal**; further picks are **Good deal**, each with a short concrete “Why this pick.” There is no reserved cheapest-card or highest-grade slot. Do not manufacture three by promoting uncertain identity, missing numeric grade, unknown delivery or conflicting evidence. Explain price differences with computed arithmetic and cite actual saved condition findings. Never silently change the user's filters. A recommendation does not require a below-market price. Exact-printing PSA and CGC recorded sales can provide separate reference context; raw condition valuation and resale economics require their own matched evidence and remain distinct.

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

1. **Current implementation pass:** full gallery, shared listing-analysis cache, bounded parallel work, honest counts, three automatic identity/condition/deal stages, mandatory supported numerical grades for recommended raw copies, up to three useful picks, listing chat and measured performance. No optional Deep dive.
2. **Next:** validate condition quality against representative examples and harden shared listing evidence for multiple users.
3. **Later:** stronger-model comparison where evidence justifies the cost, deeper matched sales research and additional vetted data adapters.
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
- The ordinary search completes identity, condition and final deal selection automatically, without an optional Deep dive control or required per-card review click. Listing chat still answers from private saved evidence and opens the cited seller photos.
- For this delivery, the requested Blastoise search reaches the actual end-to-end result before pushing. Record whether identity, numerical grades, current terms and the final pick were supported, including any partial coverage or unresolved issue.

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
