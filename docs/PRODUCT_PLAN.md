# Pokescout product plan

**Approved direction - implementation in progress**
Saved November 27, 2026. This is the durable product roadmap, not a claim that the planned features are complete. The private main-branch checkpoint before this work is `0def122`. Update implementation status and evidence as each phase lands.

## December 16, 2026 · Graded copies

Show significant holder scratches and scuffs below the printed grade. Identify the seller disclosure or the relevant photo. Ignore minor surface marks. Keep cosmetic wear separate from card condition and rank eligible copies by delivered price as before. Hold back cracked, opened or tampered holders. Use the existing label check and never buy an extra reading for holder wear.

The server schedules known graded printings. Keep the original search ID and spending limits across retries and tabs. Fetch quotes only when the item price could affect the outcome, and revisit skipped prices older than five minutes. Recheck an edited listing once. Stream verified matches while work continues. Label the leader **Best deal so far** during an incomplete comparison and **Best deal** at completion. Show **Next best deal** and **Third best deal** below the winner for the same printing and grade. Keep other printings out of the result cards. Keep equal delivered totals visibly tied.

For a known set and number, compare item price plus destination shipping before buying label reviews. Verify the three lowest eligible offers, including ties at the third price. Move to the next price if a label fails, a quote changes, or the final comparison loses an offer. A different edition or finish cannot fill an open slot. Retain the ungraded quality assessment and the broader discovery path.

Compare standard PSA, CGC and BGS copies by exact English printing, finish, edition, grading company and label grade. The same buyer price limits, eBay feedback floor, offer refresh and destination shipping rules apply. Lead with the lowest delivered total before tax and up to two comparable alternatives. Show how much more each costs than the winner. Any edition and Any finish widen the initial pool. Stop once higher totals cannot beat or tie third place. A buyer can still target another edition explicitly. Check the 95% seller feedback floor with the shipping quote before graded photo review. Show limited feedback history only for a known eBay feedback score of 25 or less. Recheck the order if the final quote changes. A photo cannot authenticate a holder or certificate.

Use one automatic label and printing check for each new graded listing. Read the full label first, including the grading company, overall grade, card name, set, number, finish and edition line above the barcode. Read the label again when confirming identity within that same pass. Retain a clear reading when another view is partial. A legible label can correct a weaker inference. The server compares the label and card front with the request before ranking and holds back conflicting copies. A cropped edition line alone cannot establish Unlimited. Show those facts on the result. Certificate digits are optional and belong under Card details and sources. Missing digits never require another call. Keep AI interpretation, optional exact recorded sales and listing chat. Let buyers ask about a verified graded offer as soon as its own review is ready. Skip raw condition assessment, estimated grades, finalist regrading and AI selection for graded searches. The three-stage workflow described below applies to ungraded cards.

When the buyer specifies an edition with a card name, find printings that could actually have that edition before offering choices. Show the selected catalog scan straight on, preserving all card edges. One verified current graded offer can be the pick. State when it has no second equivalent offer to compare.

For a resolved graded printing, make one price-sorted eBay Browse search for up to 200 listings. Use the name, set, short number, requested year if present, grading company and grade. For original English Base Set, allow either the set name or the 1999 label year in that same request. Verify the buyer’s actual year and printing independently. Leave finish, edition and the denominator out of the keywords so abbreviated titles can reach review. Confirm the full printing and grade from seller photos. Use the same label check to reject unrelated copies. Verify destination shipping separately before ranking. The three-page retrieval rule below still applies to ungraded searches. Show the source of the certificate number, conflicting or unavailable records, seller feedback and any eBay authentication coverage separately. Registration of a number does not prove the physical slab is authentic.

Use PKMNPrices first for catalog data and artwork. Consult TCGdex for missing or incomplete evidence, including a requested year or a missing or unsuitable edition photo. Skip edition checks on the catalog image when the buyer accepts any edition. The seller's photos still need to establish the actual edition.

When a shopper types a description, use the options already on the form as defaults. Explicit terms in the new description take priority. Edits made after typing take priority over those terms. Reflect the resolved settings in the visible controls and use the same values in the search and label checks.

### To do · Start eBay before stock photo checks finish

- [ ] Take reference photo edition checks out of the wait before eBay. On December 16, the 1999 Base Set Charizard Unlimited PSA 8 search took 20.2 seconds to reach eBay. Interpretation took 8.6 seconds and the catalogs took about 3.6 seconds. Two stock photo checks ran in parallel during the remaining 7.9 seconds. The slower AI request alone took 7.65 seconds. The first eBay page took 0.6 seconds.
- [ ] Once the printing is resolved, start the listing search. Reuse verified catalog scans immediately. Reserve space for a missing reference photo and load it separately if needed. Never show another edition as the requested one. Keep seller label verification, cancellation, saved evidence and the same spending account intact.
- [ ] Verify with a slow, failed and cached photo check. The first Browse request should proceed for a resolved printing even if the photo never arrives. Check that changing the card cannot show a late photo from the previous search. Record interpretation, catalog lookup, photo check and time to first listing separately.

## December 16, 2026 · Search cost and coverage

Target $0.10–$0.25 in AI usage for a typical ungraded search with any condition. Keep photo-based identity and condition checks, refreshed offers, comparison, finalist checks and listing chat. For new requests the default model is `gpt-6-luna`. Reuse accepted answers when the underlying evidence and instructions match.

One server-issued ID follows the search from interpretation through the listing comparison. Unsubmitted edits, retries and catalog choices share a $0.01 preparation allowance per account until a search starts or the Central day changes. Only the owning account can redeem a preparation, once. Interpretation checks eligibility but does not debit a search credit. The listing request still controls free searches, paid credits and repeats. The server admits up to six interpretation attempts per account and 18 per public network in a rolling minute.

Cumulative AI reservations, including preparation, can reach $0.20 during photo review, $0.23 during finalist checks and $0.25 for comparison and chat. Stricter local caps still apply. These are limits on estimated spending. Every started search counts, including one that fails, finds no listings or ends without a pick (Andrew, December 16). There are no refunds.

Admin, search admission and every paid dispatch read one shared daily AI budget. `POKESCOUT_DAILY_AI_USD` defaults to $3 and resets at midnight Central. A lower legacy `POKESCOUT_FREE_DAILY_USD` setting is honored when the new setting is absent. Zero or invalid values pause shared spending. Exemption from this budget is separate from unlimited search credits.

If photo work reaches its limit, let active checks finish, compare supported copies and indicate limited coverage. Keep every eligible assessment in the comparison. Shorten the details only when at least five cheaper copies of the same printing already meet or exceed the assessed quality.

Offline check only. At [Luna rates](https://developers.openai.com/api/docs/models/gpt-6-luna), the same token counts and service tiers across 11 historical searches would average about $0.22 before limits, down from $1.50. In recorded completion order, the $0.19 photo allowance would reach 10 previous first picks and miss the Base Set Blastoise first pick. Actual coverage, photo accuracy, ranking and billed cost still need validation before release.

## Search workflow

On each fresh visit, show three cards drawn from the 200 highest-ranked searchable English printings on [Pooka's popularity chart](https://pooka.app/list/cards/popularity?language=en&category=popular). Popularity reflects interest from Pooka collectors. It does not establish sales volume or value. Exclude entries without usable numbers, including letter-only variants listed as zero. Use [TCGdex](https://api.tcgdex.net/v2/en/sets) for printed set sizes where available.

Keep the suggestions stable during edits. Shuffle replaces all three names without changing the search. Selecting a card fills the form with its printing, keeps price limits and waits for submission. Only the three visible thumbnails load. Views and shuffles use the local server and spend no provider credits.

The running app checks the ranking date on startup and hourly. It refreshes once per Central day, including on the next launch after downtime. It loads public rankings and set metadata, downloads only missing scans, and publishes a complete snapshot atomically in the app data directory. A failed refresh leaves the last complete ranking available until the next automatic attempt. The bundled snapshot covers first use offline. Refreshing needs no rebuild or manual command.

**Current revision, acceptance pending:** three automatic AI stages—lightweight triage, closer identity and condition assessment, then deal comparison—with listing chat retained and no optional Deep dive or extra review click. Up to three relevance pages supply up to 600 unique listings; the former 40-identity and 12-condition quotas are removed. The historical Blastoise run predates this revision. New Shining Magikarp, Ampharos Aquapolis and Blastoise acceptance, rendered results, elapsed time and actual provider cost still need verification in [CARD_SEARCH.md](CARD_SEARCH.md).

The November 27 recovery pass streams each retrieved page into four shared review workers. Plausible copies can enter condition review while other copies are being identified; the eight-dispatch global limit is unchanged. Ordinary listing failures retain accepted evidence and allow other copies to finish. Storage, account-wide spending and quota failures still stop further work. Tentative broad printing ambiguity defers further condition work until the intended printing is selected. No additional paid stage is introduced.

**Latest evidence decision:** readable, agreeing seller photos can resolve incorrect seller identity text. Keep the wanted photographed card even when the title or item specifics have the wrong name, number, set, language, finish, edition, grader or grade. Retain those seller corrections for explanation; do not let the same corrected field disqualify the card again during condition review, refreshed terms, chat or final deal selection. Actual conflicting photos, wrong photographed cards/releases, structural lots/variations/proxies, material damage and unavailable offers remain safeguards. eBay remains authoritative for current item price, destination shipping and availability. Release year requires catalog evidence for the photographed printing; the printed copyright line alone is not the release year.

The latest decision replaces the earlier separate medium-reasoning identity escalation and paid wear screen with a lightweight first pass and one combined full-photo second-stage assessment. Stage two rechecks identity and printing while returning condition, a PSA estimate and a distinct CGC estimate. Photo-backed corrections supersede weak triage findings; wrong cards cannot advance to final comparison. Legacy accepted analyses remain retained, but are not evidence of a new CGC assessment. The latest integrated offline checkpoint passed 454 tests with one optional SQL integration skip; revised live acceptance remains pending.

## 1. Product direction and current baseline

### The job to be done

Find the best current eBay offer for the card the person intended, with enough photos and evidence to make a confident choice. “Find a deal” means the best current matching offer found, including item price and destination shipping before tax. It does not require a below-market price. One eligible listing can be the best available offer. Below-market value, grading economics and resale profit belong to the later Flipper workflow.

People can describe a card naturally, correct the interpreted identity, choose an edition and condition, and set optional minimum and maximum totals. A clear match should proceed without an unnecessary confirmation click. Catalog artwork is a reference for recognition; it is separate from the seller's actual photos and never promises the offered copy is mint.

The acceptance goal is that someone can type `1999 Raichu` and receive current deals with seller photos, delivered totals and a brief explanation of each pick, without operating the analysis stages manually. A genuinely ambiguous printing may require a choice; missing catalog metadata alone must not silently bypass AI or end the search with an unreviewed pile of listings. Photos can establish the observed name and number, which are then joined to exact catalog identity before comparison.

Every submitted description requires AI interpretation before catalog resolution, including a single Pokémon name. No word-count shortcut may bypass this stage. Reuse accepted interpretations for unchanged input and retain a user's explicit catalog choice. On November 27, the letters-only shortcut incorrectly treated “Ampharos Aquapolis” as a complete card name, skipping useful catalog resolution and its reference artwork; this behavior is rejected.

When readable photos correct seller identity, show a neutral note naming the affected fields, with “Identified in photos” and “Seller listed” details. Recommendation wording uses condition and supported grades rather than “cleaner.” A stronger successful identity analysis of unchanged photos takes precedence over earlier weaker uncertainty; genuine conflicting photo evidence still needs resolution.

Matching the requested card stays an internal eligibility requirement. Do not display a success banner merely for finding a matching card; prominent labels identify recommended deals and material concerns. Condition-quality calibration remains a follow-up: the user flagged visible holo scratches in a preview example. That example's condition text was scripted fixture content, so it cannot establish live-model accuracy.

### Baseline before the November 27 implementation phases

- PKMNPrices is the preferred configured catalog source, with accepted evidence reused and TCGdex available for fallback or missing metadata.
- At that baseline, search retrieved up to 200 eBay summaries and attempted up to 20 listing-detail refreshes within a shared 60-second deadline.
- Automatic identity reviews then worked through candidates by quoted total and stopped when the remaining checked quotes could not improve the supported offer. The current quality-for-money workflow supersedes that early-stop behavior.
- The earlier review read at most three seller photos. That historical analysis cap was never the intended gallery limit.
- Invalid accepted AI evidence becomes an unconfirmed, ineligible listing. Provider, storage and accounting failures still stop further work while preserving completed results.
- The baseline used `gpt-5.4-mini`.

The November 27 live Mewtwo check reached seven automatic reviews and found a supported $26 offer. Coverage was partial: 200 summaries and 12 detail attempts before the deadline. The old counter did not distinguish attempts from completed refreshes; correcting that is part of this work. This is a dated acceptance example, not a standing price or exhaustive eBay search.

### Problems that motivated these changes

Earlier versions coupled the gallery too closely to a small AI photo sample and narrowed candidates before obtaining condition evidence. The current design separates the complete gallery, identity, progressive condition work and final comparison. Repeated detail/image work and sequential waits remain performance concerns to measure. Counts must distinguish discovered listings, refreshed details and completed AI analyses. The interface should show useful conclusions first and let people open the evidence when needed.

Keep the established purple/lavender palette, clear hierarchy, readable photos and progressive disclosure. Do not redesign the whole application while fixing these behaviors.

## 2. Next release: complete photos and faster feedback

### Full listing gallery, independent of AI

Opening a listing must show every distinct seller image available through the listing data, including front, back, corners, edges, surfaces and slab labels when supplied. Fetch the gallery independently of whether AI ran, failed, stopped or used only a subset. Preserve seller order, deduplicate equivalent image URLs, and use the best available source resolution without inventing unseen detail.

Provide thumbnails, a clear selected image, previous/next navigation, image count, and an accessible enlarged view. Lazy-load secondary images and reserve image space to avoid layout shifts. A missing image needs a local retry/error state; it must not erase the listing or block the remaining gallery. Keyboard focus, Escape, phone swiping or equivalent touch controls, and 44px targets must work. Use server-validated eBay image URLs and keep existing fetch safety controls. eBay Browse is the source of current listing details.[1]

### Reuse work and parallelize safely

Reuse already-refreshed listing details and already-downloaded photo bytes within a search. Coalesce identical concurrent requests so opening a panel and reviewing the same listing do not duplicate provider work. Reuse requires matching listing identity, photo/content version, freshness and shipping destination; a stale quote cannot become current simply because its photos are cached.

For ungraded cards the current retrieval contract is the first three relevance-ordered eBay pages returning up to 600 unique summaries and a saved candidate plan immediately. The existing four-worker automatic review flow obtains each candidate's current details and applies preflight requirements before AI. There is no separate 40-detail or 40-identity quota, eager all-details response barrier or shared 60-second detail cutoff. Known summary sellers below 95% positive feedback are excluded; missing feedback stays unknown. Missing photos or stale/unknown summary totals remain eligible for authoritative detail checks. Preserve the user's explicit price bounds, but do not choose work by cheapest price, price bands, expensive asking prices or seller adjectives. Count completed unique details separately from AI inspection. Per-route/provider timeouts, cancellation and hard budgets remain unchanged.

Near mint and Lightly played are not exposed as a supported Browse card-condition descriptor filter in this integration. Generic Used or Ungraded IDs do not mean Near mint. Apply recognized returned structured card condition for the user's selection, then assess visible condition; missing structured condition remains eligible for photo work. Do not claim eBay applied a filter the request cannot express.

The user-authorized speed correction is limited to trusted interactive card-search routes: omit soft account pacing, but retain every per-call reservation, original search attribution, hard daily quota and its 10% reserve. Automation stays paced. A historical live diagnostic showed the soft policy imposing roughly 17-second spacing after 58 recent requests despite 4,047 spendable calls above the reserve; this was an application pacing issue, not an eBay hard-quota rejection. Server-owned route context controls the exception, not client input. The current three-page retrieval retains four workers; its end-to-end timing remains to be measured.

Independent work remains bounded to **four review workers per search and eight structured AI dispatches globally**. These are concurrency limits, not per-stage listing quotas or permission to bypass provider budgets. Measure latency, rate limits, memory and spending before raising them. Preserve fairness across searches and stop scheduling new work when stopped or when the saved review plan is complete. Do not stop at the cheapest acceptable copy before reviewing higher-priced candidates that could offer meaningfully better condition. Already-accepted work must still settle and save.

### Progress that explains what is happening

Show a stable search stage, immediate pending feedback, elapsed time, and useful results as they arrive. Keep separate counts for summaries found, unique details refreshed, AI reviews completed, and unresolved/failed reviews. A batch starting is not a completed review. A cache hit can complete an analysis, but it is not a new provider request. Final states must clearly say complete, partial, stopped or failed and retain usable results.

The initial goal is to reduce redundant requests and time to the first usable result, not claim a fixed search time before measurement. Capture stage timings and compare cold searches with warm-cache repeats.

## 3. Condition analysis and recommendation quality

### Separate identity from condition

Use separate saved triage and full-assessment results. Triage identifies plausible copies without grading them or requiring every identity detail to be resolved. One closer full-photo response then independently confirms exact identity and printing while assessing the actual copy's condition. It replaces weaker guesses with supported photo findings rather than buying a separate identity escalation followed by another grading request. Finally compare supported quality and delivered price. Examine visible centering, corners, edges, surface wear, scratches, creases and damage; keep seller-stated condition separate from the AI conclusion. Reuse accepted assessments of unchanged evidence. A failed full-assessment request cannot erase a valid saved identity or prior usable assessment; changed evidence and actual photo conflicts still invalidate it.

Use the compact labels **AI condition**, **AI estimated PSA grade** and **AI estimated CGC grade**. Both numerical estimates come from the same full assessment; never convert one automatically into the other. Every recommended ungraded copy needs a supported PSA integer estimate from 1 to 10 and an independent CGC estimate from 1 to 10 in half-point increments. Legacy single-grade evidence stays labeled generically and cannot substitute for a current combined assessment. With useful seller photos, request the best-supported estimates rather than reflexively withholding them because photos cannot establish a professional grade. Show the visible reasons beside their photo evidence. Keep confidence information internal or in expanded evidence; do not put confidence percentages on the default listing card. These are AI estimates, not certified PSA or CGC grades. A copy with genuinely unusable evidence remains in other listings and cannot become a recommended deal. The desired 1–2% rejection rate is an evaluation hypothesis, not a quota to enforce by inventing grades. A generic card back cannot identify the card or establish the front's foil finish.

Avoid repeated disclaimer banners. Put one clear explanation in About and keep the local AI labels visible. Put material concerns beside the listing where they affect the decision. Never imply that a photo establishes authenticity, the exact unseen surface, or the copy that will arrive.

### Three automatic stages

The ordinary search performs the required work without a click on every card:

1. **Triage the listing.** Each eligible summary gets authoritative details and a lightweight lead-photo identity reading as its worker becomes available. Reject clear wrong cards and preserve plausible candidates, including unresolved details for the closer pass. Triage does not grade, authenticate or buy a full-gallery stronger identity analysis. Reuse accepted evidence and preserve the 95% known-seller floor.
2. **Confirm identity and assess condition.** One full-gallery assessment checks the actual name, number, printing, edition and language while estimating condition and separate PSA and CGC grades. A saved plausible triage result can enter this stage even when exact identity is unresolved. This request uses the configured model with reasoning none and the existing 4,200-output-token budget. It can correct or reject stage-one findings, and its stronger evidence takes precedence. There is no separate paid wear screen, identity escalation, 12-copy cap or price-band sampling. Inspect every usable distinct seller photo within existing payload limits and reuse accepted current full assessments. Missing numeric support cannot become a recommendation, and actual certified slab grades remain separate from raw estimates.
3. **Choose the deals.** Refresh current terms and load optional exact matched-sale context before the final AI comparison selects Best overall deal and distinct useful alternatives from all fully eligible copies. The model compares supported quality for the money, not simply the lowest total or a price divided by grade. Missing optional sales do not disqualify a supported current deal.

Do not show a separate Deep dive control or require a second review action to complete this flow. Show reviewed versus available image counts; never imply every photo was reviewed when a limit or failed image prevents it. Reuse accepted findings rather than pay to repeat identical work. **Ask about this card** stays inside the listing, using its private saved evidence and clickable inline photo citations. Chat explains available evidence; it is not a hidden additional assessment stage. Any future credit cost must be shown before starting; chat must acknowledge gaps.

### Rank comparable offers

Present up to five useful deals ordered by the final AI comparison of supported quality, delivered price, seller information and photo evidence. The first is **Best overall deal**; further picks are **Good deal**, each with a short concrete “Why this pick.” There is no reserved cheapest-card or highest-grade slot. Do not manufacture five by promoting uncertain identity, missing numeric grade, unknown delivery or conflicting evidence. Explain price differences with computed arithmetic and cite actual saved condition findings. Never silently change the user's filters. A recommendation does not require a below-market price. Exact-printing PSA and CGC recorded sales can provide separate reference context; raw condition valuation and resale economics require their own matched evidence and remain distinct.

Only explicit user price bounds exclude current candidates on price in this phase; there is no market-outlier pruning or universal $10,000 cutoff. Future outlier handling would require exact card, printing, condition and grading evidence. “Any condition” permits differing wear; it does not make wear irrelevant or relax identity checks.

## 4. Shared evidence, private searches and billing

### Local storage first — November 27 decision

The user explicitly chose to remove Azure SQL from the active local app while finishing the core search. Its size quota stopped live acceptance work. Use the already-supported file backend, retaining the active search reviews, original spending records, eBay account quota and relevant completed/unresolved AI dispatch records. The user subsequently deferred the bulk history transfer: carry over only the working state needed for current searches and preserve the larger archive unchanged in SQL. Do not reset the ledger or repurchase accepted analysis because storage changed. Cloud storage, bulk historical restoration and cross-user sharing remain later work. This decision does not change the three-stage search, seller rule, grading requirements or comparison criteria.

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

1. **Current implementation pass:** full gallery, shared listing-analysis cache, bounded parallel work, honest counts, three automatic identity/condition/deal stages, mandatory supported numerical grades for recommended raw copies, up to five useful picks, listing chat and measured performance. No optional Deep dive.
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
- Five recommendations appear only when five qualify. Inclusive price bounds and exact card identity remain enforced; outlier logic does not discard legitimate expensive printings by a fixed dollar cap.
- AI condition/grade labels distinguish estimates from seller facts. Missing evidence never produces a fabricated grade. The existing model is compared against representative evidence before a stronger-model default is considered.
- The ordinary search completes identity, condition and final deal selection automatically, without an optional Deep dive control or required per-card review click. Listing chat still answers from private saved evidence and opens the cited seller photos.
- For this delivery, Shining Magikarp, Ampharos Aquapolis and the requested Blastoise search must reach the actual end-to-end result before pushing. Inspect the rendered recommendation, complete gallery, total and “Why this pick.” Record whether identity, numerical grades, current terms and the final pick were supported, including partial coverage or unresolved issues. These revised-flow checks, timing and actual provider cost remain pending; earlier live runs are historical evidence only.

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

### Stage-three brainstorming, not an additional implementation commitment

The user suggested comparing candidates with each other and using matched pricing evidence. Other discussed lenses are removing clearly inferior same-printing choices, testing whether a quality improvement justifies its price premium, comparing within condition groups, and considering seller/return/photo terms. These are possible inputs to one final decision, not six new AI runs, six user controls or permission to regrade the cards. No additional ranking methods are approved by that brainstorming alone.

### November 27 follow-up: printing retention and wider retrieval

The user approved the first three Browse pages in the same correction (superseding the pasted audit's one-page constraint). Preserve relevance order, deduplicate listings, stop at the end, retain successful pages on later-page failure, and retain cancellation and accounting. Four review workers and eight global AI dispatches remain unchanged. Extra eligible copies may increase condition-assessment cost and latency; no new paid screening stage is added.

Catalog intent and tentative observed printing groups are separate. A selected printing may narrow broad intent, but an initially misgrouped plausible listing still receives the existing full identity/condition assessment. Full assessments are reconciled before comparison; known wrong cards stay excluded. Unsupported seller-text citations are discarded without treating them as facts or discarding independent valid photo evidence. Invalid photo references and real photo conflicts remain material. Numeric estimates still need valid condition evidence.

Target five supported ranked choices, with no cheapest-only slot. Reasons include the comparison copy's condition and delivered price rather than referring only to an unseen seller. A cropped first photo is not itself an exclusion: use the complete gallery and do not invent unseen details. Live acceptance remains pending.


## November 27 photographic condition policy

The latest user decision supersedes earlier strict coverage and seller-condition rules. Ordinary photos can support low-confidence condition and independent PSA/CGC estimates. Glare, missing angles and a failed gallery image do not erase supported estimates. Keep observed condition, confidence/visibility limitations and processing status separate. Seller wear labels/disclosures remain visible but do not override photographic condition. Unknown shipping retains the listing and assessment with a null delivered total; known current destination totals are still needed for delivered-price comparison. Technical failures are retained for recovery, not treated as proof of poor condition.
