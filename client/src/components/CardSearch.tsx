import { useEffect, useRef, useState, type FormEvent } from "react";
import { fetchShippingDestination } from "../api";
import { SHIPPING_DESTINATION_REVISION, SHIPPING_DESTINATION_SAVED } from "./ShippingDestination";
import styles from "./CardSearch.module.css";
import { SearchListingCard as ListingCard, type ReviewState, type ReviewControls } from "./SearchListingCard";
import { AUTO_REVIEW_LIMIT, autoReviewListings, reviewCandidates, rankOffers, selectedReference } from "../search-workflow";
import type { CardSearchRequest, CardSearchResponse, SearchListing } from "../../../shared/card-search.ts";
import type { SearchPlan, CatalogChoice } from "../../../shared/search-plan.ts";
import { validShippingZip } from "../../../shared/shipping-zip.ts";
import type { ListingReview } from "../../../shared/listing-review.ts";

type SearchInput = { name: string; number: string; set: string; finish: string; condition: string; grader: string; grade: string; edition: string; minPrice: string; maxPrice: string };
type Listing = SearchListing;
type SearchResult = CardSearchResponse;
const initial: SearchInput = { name: "", number: "", set: "", finish: "any", condition: "near-mint", grader: "raw", grade: "9", edition: "any", minPrice: "", maxPrice: "" };
const examples = [
    { name: "Pikachu", number: "173/165", set: "151", finish: "holo", label: "Pikachu", subtitle: "151 · 173/165" },
    { name: "Charizard ex", number: "199/165", set: "151", finish: "holo", label: "Charizard ex", subtitle: "151 · 199/165" },
    { name: "Umbreon VMAX", number: "215/203", set: "Evolving Skies", finish: "holo", label: "Umbreon VMAX", subtitle: "Evolving Skies · 215/203" },
];
const money = (value: number | null) => value === null ? "Not quoted" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
const finishLabels = { holo: "Holo", "reverse-holo": "Reverse holo", "non-holo": "Non-holo" };
const time = (value: string) => new Date(value).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const priceRangeLabel = (range: NonNullable<SearchResult["priceRange"]>) => range.minPrice === null ? `Up to ${money(range.maxPrice)}`
    : range.maxPrice === null ? `${money(range.minPrice)} and up` : `${money(range.minPrice)}–${money(range.maxPrice)}`;
function SearchIcon() { return <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" /></svg>; }
function CatalogArtwork({ card }: { card: CatalogChoice }) {
    const [failed, setFailed] = useState(false);
    useEffect(() => setFailed(false), [card.catalogId, card.image]);
    let image: string | null = null;
    try {
        const url = new URL(card.image ?? "");
        if (url.protocol === "https:" && ["assets.tcgdex.net", "images.pkmnprices.com"].includes(url.hostname) && !url.username && !url.password && !url.port && !url.search && !url.hash) image = url.href;
    } catch { /* Missing catalog artwork has a stable placeholder. */ }
    return <figure className={styles.referenceArtwork}>
        <div>{image && !failed ? <img src={image} width="245" height="337" alt={`${card.name}, ${card.set} ${card.number} — catalog reference`} decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} /> : <span>Reference image unavailable</span>}</div>
        <figcaption>Reference image</figcaption>
    </figure>;
}

export function CardSearch({ onShippingSettings }: { onShippingSettings: () => void }) {
    const [form, setForm] = useState(initial);
    const [detailsOpen, setDetailsOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [phase, setPhase] = useState<"understanding" | "searching" | "reviewing">("searching");
    const [choicesOpen, setChoicesOpen] = useState(true);
    const [selectedCatalogId, setSelectedCatalogId] = useState<string | null>(null);
    const [reviewProgress, setReviewProgress] = useState({ completed: 0, total: 0 });
    const [completion, setCompletion] = useState<"complete" | "partial" | null>(null);
    const [autoReviewNote, setAutoReviewNote] = useState("");
    const [elapsed, setElapsed] = useState(0);
    const statusPanel = useRef<HTMLDivElement>(null);
    const [plan, setPlan] = useState<SearchPlan | null>(null);
    const [result, setResult] = useState<SearchResult | null>(null);
    const [error, setError] = useState("");
    const [searchStopped, setSearchStopped] = useState(false);
    const [zip, setZip] = useState<string | null>(null);
    const [shippingError, setShippingError] = useState(false);
    const [destinationChanged, setDestinationChanged] = useState(false);
    const [submitted, setSubmitted] = useState("");
    const [candidatesOpen, setCandidatesOpen] = useState(false);
    const [shownCandidates, setShownCandidates] = useState(6);
    const [reviewStates, setReviewStates] = useState<Record<string, ReviewState>>({});
    const [reviewBusyId, setReviewBusyId] = useState<string | null>(null);
    const [resultCriteria, setResultCriteria] = useState<(SearchInput & { year: number }) | null>(null);
    const reviewController = useRef<AbortController | null>(null);
    const reviewSequence = useRef(0);
    const controller = useRef<AbortController | null>(null);
    const searchField = useRef<HTMLInputElement>(null);
    const searchForm = useRef<HTMLFormElement>(null);
    const maxPriceField = useRef<HTMLInputElement>(null);
    const resultsHeading = useRef<HTMLHeadingElement>(null);
    const knownZip = useRef<string | null | undefined>(undefined);
    const seq = useRef(0);
    const manualFields = useRef(new Set<keyof SearchInput>());
    const planHeading = useRef<HTMLHeadingElement>(null);
    const budgetError = form.minPrice !== "" && form.maxPrice !== "" && Number(form.minPrice) > Number(form.maxPrice)
        ? "Maximum price must be at least the minimum price." : "";
    useEffect(() => {
        if (!busy) return;
        const started = Date.now(); setElapsed(0);
        const timer = window.setInterval(() => setElapsed(Math.floor((Date.now() - started) / 1000)), 1000);
        return () => window.clearInterval(timer);
    }, [busy]);
    useEffect(() => { maxPriceField.current?.setCustomValidity(budgetError); }, [budgetError]);
    useEffect(() => {
        let active = true;
        let shippingSequence = 0;
        const shipping = new AbortController();
        function acceptZip(value: string | null) {
            if (knownZip.current !== undefined && knownZip.current !== value) {
                controller.current?.abort(); seq.current++; setBusy(false); setDestinationChanged(true);
                clearReviews();
            }
            knownZip.current = value; setZip(value); setShippingError(false);
        }
        async function loadZip() {
            const revision = ++shippingSequence;
            try {
                const value = await fetchShippingDestination(shipping.signal);
                if (!active || revision !== shippingSequence) return;
                acceptZip(value.zip);
            } catch { if (active && revision === shippingSequence) setShippingError(true); }
        }
        const saved = (event: Event) => {
            const destination = (event as CustomEvent<{ zip: string }>).detail?.zip;
            if (event.type === SHIPPING_DESTINATION_SAVED && validShippingZip(destination)) {
                shippingSequence++; acceptZip(destination);
            } else void loadZip();
        };
        const storage = (event: StorageEvent) => { if (event.key === SHIPPING_DESTINATION_REVISION) void loadZip(); };
        void loadZip();
        window.addEventListener(SHIPPING_DESTINATION_SAVED, saved);
        window.addEventListener("focus", saved);
        window.addEventListener("storage", storage);
        return () => { active = false; shipping.abort(); controller.current?.abort(); reviewController.current?.abort(); reviewSequence.current++; window.removeEventListener(SHIPPING_DESTINATION_SAVED, saved); window.removeEventListener("focus", saved); window.removeEventListener("storage", storage); };
    }, []);
    function clearReviews() {
        reviewController.current?.abort(); reviewController.current = null; reviewSequence.current++; setReviewBusyId(null); setReviewStates({}); setResultCriteria(null);
    }
    function update(key: keyof SearchInput, value: string) {
        clearReviews();
        if (busy) { controller.current?.abort(); seq.current++; setBusy(false); }
        manualFields.current.add(key);
        if (["name", "number", "set", "finish"].includes(key)) { setPlan(null); setSelectedCatalogId(null); setChoicesOpen(true); }
        setForm(previous => {
            const next = { ...previous, [key]: value };
            if (key === "name" && plan) for (const field of ["number", "set", "finish", "edition", "grader", "grade", "condition"] as const) {
                if (!manualFields.current.has(field)) next[field] = initial[field];
            }
            return next;
        });
    }
    function chooseCard(card: CatalogChoice) {
        if (!plan) return;
        const next = { ...form, name: card.name, set: card.set, number: card.number,
            edition: form.edition === "any" && card.edition ? card.edition : form.edition,
            finish: !manualFields.current.has("finish") ? card.finishes.length === 1 ? card.finishes[0]! : "any" : form.finish };
        const needsFinish = next.finish === "any" && card.finishes.length !== 1 && !manualFields.current.has("finish");
        const selectedPlan: SearchPlan = { ...plan, requiresReview: needsFinish,
            criteria: { ...plan.criteria, name: next.name, set: next.set, number: next.number, finish: next.finish as CardSearchRequest["finish"], edition: next.edition as CardSearchRequest["edition"] } };
        clearReviews(); setPlan(selectedPlan); setForm(next); setChoicesOpen(false); setSelectedCatalogId(card.catalogId); setDetailsOpen(needsFinish);
        if (needsFinish) {
            if (busy) { controller.current?.abort(); seq.current++; setBusy(false); }
            requestAnimationFrame(() => searchForm.current?.querySelector<HTMLSelectElement>('[name="card-finish"]')?.focus());
        } else void search(undefined, true, { fields: next, plan: selectedPlan });
    }
    async function search(event?: FormEvent, direct = false, selection?: { fields: SearchInput; plan: SearchPlan }) {
        event?.preventDefault();
        const input = selection?.fields ?? form;
        const activePlan = selection?.plan ?? plan;
        if (!input.name.trim() || busy && !selection) return;
        if (!direct && activePlan?.requiresReview) {
            if (activePlan.catalogStatus === "ambiguous" && !selectedCatalogId) {
                setChoicesOpen(true); requestAnimationFrame(() => planHeading.current?.focus()); return;
            }
            if (selectedCatalogId && input.finish === "any" && !manualFields.current.has("finish")) {
                refineSearch("finish"); return;
            }
        }
        maxPriceField.current?.setCustomValidity(budgetError);
        if (searchForm.current && !searchForm.current.reportValidity()) return;
        clearReviews(); setCompletion(null); setReviewProgress({ completed: 0, total: 0 }); setAutoReviewNote("");
        if (selectedCatalogId || plan?.choices.length === 1) setChoicesOpen(false);
        controller.current?.abort();
        const request = new AbortController(); controller.current = request;
        const current = ++seq.current;
        setBusy(true); setError(""); setSearchStopped(false); setResult(null); setDestinationChanged(false); setCandidatesOpen(false); setShownCandidates(6);
        let body = { ...input, year: activePlan?.year ?? 0, name: input.name.trim(), number: input.number.trim(), set: input.set.trim() };
        setSubmitted(JSON.stringify(input));
        requestAnimationFrame(() => statusPanel.current?.scrollIntoView({ block: "nearest", behavior: "auto" }));
        try {
            if (!activePlan && !direct) {
                setPhase("understanding");
                const overrides = Object.fromEntries(Object.entries(body).filter(([key, value]) => key !== "name" &&
                    (manualFields.current.has(key as keyof SearchInput) || key === "grade" && body.grader !== "raw" || value !== initial[key as keyof SearchInput])));
                const understood = await fetch("/api/card-search/interpret", { method: "POST", headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" },
                    body: JSON.stringify({ input: body.name, overrides }), signal: request.signal });
                const prepared: SearchPlan & { error?: string } = await understood.json();
                if (!understood.ok) throw new Error(prepared.error || "Could not understand this card description. You can fill in its details manually.");
                if (current !== seq.current || request.signal.aborted) return;
                const next = { ...initial, ...prepared.criteria, grade: prepared.criteria.grade || initial.grade,
                    minPrice: Object.hasOwn(prepared.criteria, "minPrice") ? prepared.criteria.minPrice == null ? "" : String(prepared.criteria.minPrice) : form.minPrice,
                    maxPrice: Object.hasOwn(prepared.criteria, "maxPrice") ? prepared.criteria.maxPrice == null ? "" : String(prepared.criteria.maxPrice) : form.maxPrice,
                } as SearchInput;
                setForm(next); setSubmitted(JSON.stringify(next));
                if (prepared.catalogStatus !== "skipped" || prepared.requiresReview) {
                    setPlan(prepared);
                    const exactChoice = prepared.catalogStatus === "matched" && prepared.choices.length === 1;
                    setChoicesOpen(prepared.requiresReview && !exactChoice);
                    setSelectedCatalogId(exactChoice ? prepared.choices[0]!.catalogId : null);
                }
                if (prepared.requiresReview) {
                    setDetailsOpen(prepared.catalogStatus !== "ambiguous");
                    requestAnimationFrame(() => planHeading.current?.focus({ preventScroll: true }));
                    return;
                }
                setDetailsOpen(false);
                body = { ...next, year: prepared.year ?? 0 };
            }
            setPhase("searching");
            const response = await fetch("/api/card-search", { method: "POST", headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" }, body: JSON.stringify(body), signal: request.signal });
            const data = await response.json();
            if (!response.ok) throw new Error(data.error || "The search could not be completed. Try again.");
            if (current !== seq.current || request.signal.aborted) return;
            setResult(data); setResultCriteria({ ...body }); setCandidatesOpen(false);
            if (body.set && body.number) {
                const queue = reviewCandidates(data, body);
                setReviewProgress({ completed: 0, total: queue.length });
                if (queue.length) {
                    setPhase("reviewing");
                    let activeId: string | null = null;
                    try {
                        const completed = await autoReviewListings(queue, listing => requestReview(listing, data.searchId, body, request.signal),
                            (listing, review, completed) => {
                                if (current !== seq.current) return;
                                setReviewStates(previous => ({ ...previous, [listing.id]: { result: review } }));
                                setReviewProgress({ completed, total: queue.length });
                            }, listing => { activeId = listing.id; setReviewBusyId(listing.id); }, request.signal, data);
                        setReviewProgress({ completed, total: completed });
                    } catch (cause) {
                        if (request.signal.aborted || current !== seq.current) return;
                        const message = cause instanceof Error ? cause.message : "Automatic review could not finish.";
                        if (activeId) setReviewStates(previous => ({ ...previous, [activeId!]: { error: message } }));
                        setAutoReviewNote("Automatic review stopped. The available listings are still shown; remaining photos were not reviewed.");
                        setCompletion("partial"); return;
                    } finally { if (current === seq.current) setReviewBusyId(null); }
                } else setAutoReviewNote("No suitable listing photos were available for automatic review.");
            } else setAutoReviewNote("Choose a set and card number for automatic comparison of the same printing.");
            setCompletion(data.partialReason ? "partial" : "complete");
            requestAnimationFrame(() => resultsHeading.current?.focus({ preventScroll: true }));
        } catch (cause) {
            if (current === seq.current && !request.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not reach the app. Try again.");
        } finally { if (current === seq.current) setBusy(false); }
    }
    function cancel() { controller.current?.abort(); seq.current++; setBusy(false); setReviewBusyId(null); setError(""); setCompletion(null); setSearchStopped(true); }
    async function requestReview(listing: Listing, searchId: string, criteria: unknown, signal: AbortSignal): Promise<ListingReview> {
        const response = await fetch("/api/card-search/review", { method: "POST", headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" },
            body: JSON.stringify({ listingId: listing.id, searchId, criteria }), signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "The AI review could not finish. The listings remain available.");
        if (data.listingId !== listing.id || !["likely-match", "conflicting-evidence", "unclear"].includes(data.verdict) || !Array.isArray(data.observations) || !Array.isArray(data.warnings) || !Array.isArray(data.photos))
            throw new Error("The AI review returned an unexpected result. The listing is unchanged.");
        return data;
    }
    async function reviewListing(listing: Listing) {
        if (!result || !resultCriteria || busy || destinationChanged || reviewController.current) return;
        const request = new AbortController(); reviewController.current = request;
        const current = ++reviewSequence.current;
        setReviewBusyId(listing.id); setReviewStates(previous => ({ ...previous, [listing.id]: {} }));
        try {
            const data = await requestReview(listing, result.searchId, resultCriteria, request.signal);
            if (current !== reviewSequence.current || request.signal.aborted) return;
            setReviewStates(previous => ({ ...previous, [listing.id]: { result: data } }));
        } catch (cause) {
            if (current === reviewSequence.current && !request.signal.aborted)
                setReviewStates(previous => ({ ...previous, [listing.id]: { error: cause instanceof Error ? cause.message : "Could not reach the AI review. Try again." } }));
        } finally {
            if (current === reviewSequence.current) { reviewController.current = null; setReviewBusyId(null); }
        }
    }
    function stopReview() {
        reviewController.current?.abort(); reviewController.current = null; reviewSequence.current++;
        if (reviewBusyId) setReviewStates(previous => ({ ...previous, [reviewBusyId]: { stopped: true } }));
        setReviewBusyId(null);
    }
    function reviewControls(listing: Listing): ReviewControls {
        return { state: reviewStates[listing.id], loading: reviewBusyId === listing.id,
            disabled: busy || reviewBusyId !== null || !resultCriteria || destinationChanged,
            onReview: () => void reviewListing(listing), onStop: busy ? cancel : stopReview };
    }
    function refineSearch(field: "edition" | "finish") {
        setDetailsOpen(true);
        requestAnimationFrame(() => searchForm.current?.querySelector<HTMLSelectElement>(`[name="card-${field}"]`)?.focus());
    }
    const changed = result && submitted !== JSON.stringify(form);
    const ranked = result ? rankOffers(result, reviewStates, resultCriteria as unknown as CardSearchRequest | null) : null;
    const lead = ranked?.best ?? ranked?.candidate ?? null;
    const remaining = ranked?.rows.filter(item => item.id !== lead?.id) ?? [];
    const freshResults = Boolean(resultCriteria) && !changed && !destinationChanged;
    const selectedCard = selectedReference(plan, selectedCatalogId, form);
    const conditionLabel = form.grader === "raw" ? ({ "near-mint": "Near mint", "lightly-played": "Lightly played", any: "Any condition" }[form.condition] ?? form.condition) : `${form.grader} ${form.grade}`;
    const editionLabel = { any: "Any edition", unlimited: "Unlimited", "first-edition": "1st Edition", shadowless: "Shadowless" }[form.edition] ?? form.edition;
    return <section className={styles.root} aria-label="Pokémon card search">
        <div className={styles.intro}>
            <p className={styles.eyebrow}><span className={styles.eyebrowLine} /> YOUR NEXT FIND · EBAY US</p>
            <h2>Find the card.<br /><span>Compare the real cost.</span></h2>
            <p className={styles.description}>Current listings. Matching copies. Price and shipping together.</p>
        </div>
        <form ref={searchForm} className={styles.searchPanel} onSubmit={event => void search(event)} aria-busy={busy}>
            <label className={styles.searchLabel} htmlFor="card-name">Which Pokémon card are you looking for?</label>
            <div className={styles.searchRow}>
                <div className={styles.searchInput}><SearchIcon /><input id="card-name" ref={searchField} name="card-name" autoComplete="off" placeholder="Try 1999 Charizard holo…" maxLength={240} required value={form.name} onChange={event => update("name", event.target.value)} /></div>
                <button className={styles.searchButton} disabled={busy} type="submit">{busy ? phase === "understanding" ? "Finding your card…" : phase === "reviewing" ? "Checking offers…" : "Searching eBay…" : "Find offers"}<span aria-hidden="true">{busy ? "" : "→"}</span></button>
            </div>
            <div className={styles.keyFields}>
                <label>Card number <span className={styles.optional}>(optional)</span><input name="card-number" placeholder="e.g. 173/165" maxLength={25} value={form.number} onChange={event => update("number", event.target.value)} /></label>
                <label>Set <span className={styles.optional}>(optional)</span><input name="card-set" placeholder="e.g. 151" maxLength={80} value={form.set} onChange={event => update("set", event.target.value)} /></label>
                <label>Card type<select name="card-type" value={form.grader} onChange={event => { update("grader", event.target.value); if (event.target.value === "PSA" && form.grade.includes(".")) update("grade", "9"); }}><option value="raw">Ungraded</option><option value="PSA">PSA graded</option><option value="CGC">CGC graded</option><option value="BGS">BGS graded</option></select></label>
                {form.grader === "raw" ? <label>Condition<select name="card-condition" value={form.condition} onChange={event => update("condition", event.target.value)}><option value="near-mint">Near mint</option><option value="lightly-played">Lightly played</option><option value="any">Any condition</option></select></label> : <label>Grade<select name="card-grade" value={form.grade} onChange={event => update("grade", event.target.value)}>{["10", "9.5", "9", "8.5", "8", "7.5", "7", "6", "5", "4", "3", "2", "1"].filter(value => form.grader !== "PSA" || !value.includes(".")).map(value => <option key={value}>{value}</option>)}</select></label>}
            </div>
            <fieldset className={styles.priceRange} aria-describedby={budgetError ? "price-range-help price-range-error" : "price-range-help"}>
                <legend>Price range <span>(optional)</span></legend>
                <div className={styles.priceFields}>
                    <label htmlFor="card-min-price">Min ($)<input id="card-min-price" name="card-min-price" type="number" inputMode="decimal" min="0" step="0.01" placeholder="No minimum" value={form.minPrice} onChange={event => update("minPrice", event.target.value)} /></label>
                    <label htmlFor="card-max-price">Max ($)<input ref={maxPriceField} id="card-max-price" name="card-max-price" type="number" inputMode="decimal" min="0" step="0.01" placeholder="No maximum" value={form.maxPrice} aria-invalid={budgetError ? true : undefined} aria-describedby={budgetError ? "price-range-error" : undefined} onChange={event => update("maxPrice", event.target.value)} /></label>
                    <p id="price-range-help">Item + quoted shipping, before tax. Leave either end blank for no limit.</p>
                </div>
                {budgetError && <p id="price-range-error" className={styles.fieldError} role="status">{budgetError}</p>}
            </fieldset>
            <div className={styles.searchMeta}><button type="button" className={styles.textButton} aria-expanded={detailsOpen} aria-controls="printing-options" onClick={() => setDetailsOpen(!detailsOpen)}>Finish & edition <span aria-hidden="true">{detailsOpen ? "−" : "+"}</span></button><button type="button" className={styles.textButton} onClick={onShippingSettings}>{shippingError ? "Check shipping settings" : zip ? `Ship to ${zip}` : "Add shipping ZIP"}<span aria-hidden="true">↗</span></button></div>
            {detailsOpen && <div className={styles.printingOptions} id="printing-options"><label>Finish<select name="card-finish" value={form.finish} onChange={event => update("finish", event.target.value)}><option value="any">Any finish</option><option value="holo">Holo</option><option value="reverse-holo">Reverse holo</option><option value="non-holo">Non-holo</option></select></label><label>Edition<select name="card-edition" value={form.edition} onChange={event => update("edition", event.target.value)}><option value="any">Any edition</option><option value="unlimited">Unlimited</option><option value="first-edition">1st Edition</option><option value="shadowless">Shadowless</option></select></label><p>English single cards, available to buy now. A card number and set help keep different printings apart.</p></div>}
        </form>
        {plan && <section className={`${styles.interpretation} ${!choicesOpen ? styles.selectedCard : ""}`} aria-label="Understood card details">
            <div className={selectedCard && !choicesOpen ? styles.referenceCard : undefined}>
                {selectedCard && !choicesOpen && <CatalogArtwork card={selectedCard} />}
                <div className={styles.referenceInfo}>
                    <div className={styles.selectionHeader}><div><p className={styles.eyebrow}>{selectedCard ? "YOUR CARD" : plan.choices.length ? "CHOOSE YOUR CARD" : "CHECK YOUR SEARCH"}</p>
                        <h3 ref={planHeading} tabIndex={-1}>{selectedCard ? selectedCard.name : form.name}</h3></div>
                        {selectedCard && <button type="button" className={styles.textButton} aria-expanded={plan.choices.length > 1 ? choicesOpen : undefined} onClick={() => {
                            if (plan.choices.length > 1) setChoicesOpen(value => !value);
                            else { searchField.current?.focus(); searchField.current?.select(); }
                        }}>{choicesOpen ? "Hide choices" : "Change card"}</button>}
                    </div>
                    {selectedCard && !choicesOpen && <>
                        <dl className={styles.referenceFacts}>
                            <div><dt>Set</dt><dd>{selectedCard.set}</dd></div>
                            <div><dt>Card number</dt><dd>{selectedCard.number}</dd></div>
                            {selectedCard.year && <div><dt>Release year</dt><dd>{selectedCard.year}</dd></div>}
                            {selectedCard.finishes.length > 0 && <div><dt>{selectedCard.finishes.length > 1 ? "Available finishes" : "Finish"}</dt><dd>{selectedCard.finishes.map(finish => finishLabels[finish]).join(" / ")}</dd></div>}
                        </dl>
                        <p className={styles.referenceCriteria}><span>Looking for</span> {form.grader === "raw" ? "Ungraded · " : ""}{conditionLabel} · {editionLabel}</p>
                        <p className={styles.referenceCaption}>{selectedCard.provider ?? "TCGdex"} catalog artwork. Check seller photos for the actual copy, edition and condition.</p>
                    </>}
                </div>
            </div>
            {choicesOpen && <>
                {plan.catalogStatus === "ambiguous" && <p>{plan.choices.length ? "Choose a card to start comparing offers." : "Add a set or card number to narrow these results."}</p>}
                {plan.catalogStatus === "ambiguous" && <div className={styles.catalogChoices}>{plan.choices.map(card => <button key={card.catalogId} type="button" onClick={() => chooseCard(card)} aria-pressed={selectedCatalogId === card.catalogId}>
                    <strong>{card.name} · {card.number}</strong><span>{card.set}{card.year ? ` · ${card.year}` : ""}{card.finishes.length ? ` · ${card.finishes.map(finish => finishLabels[finish]).join(" / ")}` : ""}</span>
                </button>)}</div>}
                {plan.notes.length > 0 && <details className={styles.planNotes}><summary>How we identified this card</summary><ul>{plan.notes.map(note => <li key={note}>{note}</li>)}</ul></details>}
            </>}
            {plan.requiresReview && (plan.catalogStatus !== "ambiguous" || selectedCard && !choicesOpen) && !busy && !result && <div className={styles.confirmPlan}>
                <p>{selectedCard ? "Choose a finish above, then find offers." : "The catalog could not confirm this card. You can edit the fields or search them as entered."}</p>
                {!selectedCard && <button type="button" className={styles.textButton} onClick={() => void search(undefined, true)}>Search entered details <span aria-hidden="true">→</span></button>}
            </div>}
        </section>}
        <div ref={statusPanel} className={busy ? styles.progressPanel : styles.completionPanel} role="status" aria-live="polite" aria-atomic="true">
            {busy ? <><span className={styles.spinner} aria-hidden="true" /><div><strong>{phase === "understanding" ? "Finding your card" : phase === "searching" ? "Searching current eBay offers" : `Checking offer ${reviewProgress.completed + 1}`}</strong>
                <p>{phase === "understanding" ? "Reading your description and checking the catalog." : phase === "searching" ? "Comparing item prices, delivery costs and seller details." : "Checking titles and photos, starting with the lowest total."} <span aria-hidden="true">{elapsed}s elapsed</span></p></div><button type="button" className={styles.textButton} onClick={cancel}>Stop search</button></>
                : result && completion && freshResults ? <><span aria-hidden="true">{completion === "complete" ? "✓" : "!"}</span><div><strong>{completion === "complete" ? "Search complete" : "Search finished with partial results"}</strong><p>{result.searched} listings scanned · {result.detailChecks} detail checks · {reviewProgress.completed} {reviewProgress.completed === 1 ? "listing" : "listings"} checked by AI</p></div></> : null}
        </div>
        {searchStopped && <p className={styles.notice} role="status">Search stopped. Any results below are partial; you can search again.</p>}
        {error && <div className={styles.error} role="alert"><strong>Search update</strong><p>{error}</p>{!busy && <button type="button" className={styles.textButton} onClick={() => void search(undefined, true)}>Search the entered fields directly</button>}</div>}
        {result && <section className={styles.results} aria-label="Search results">
            <div className={styles.resultsHeader}><div><p className={styles.eyebrow}>THE SHORTLIST</p><h2 ref={resultsHeading} tabIndex={-1}>{busy ? "Comparing current offers" : !freshResults ? "Previous search results" : ranked?.best ? "Best current offer found" : lead ? "Lowest-priced candidate found" : "No matching offer in this search"}</h2><p>{result.query}</p></div><p className={styles.timestamp}>Checked {time(result.checkedAt)}<br />{result.searched} listings scanned · {result.detailChecks} detail checks</p></div>
            {(changed || destinationChanged || !resultCriteria) && <p className={styles.notice} role="status">{destinationChanged ? "Shipping destination changed." : "Your search details have changed."} Search again for updated results.</p>}
            {result.priceRange && <p className={styles.appliedBudget}>Price range: {priceRangeLabel(result.priceRange)} total · before tax</p>}
            <p className={styles.resultNotice}>{!freshResults ? "These results belong to the previous search. Search again to compare your updated selection." : ranked?.best ? "Lowest item + shipping total among the matching offers checked." : lead ? "The lowest-priced option found. Check the remaining issue below before buying." : "No listing met the selected card and price requirements in the checked results."}</p>
            {autoReviewNote && <p className={styles.autoReviewNote}>{autoReviewNote}</p>}
            {result.partialReason && <p className={styles.notice} role="status">{result.partialReason === "detail-time-limit"
                ? "The search reached its 60-second detail-check limit. Completed checks are shown; some listings were not refreshed. Any recommendation compares only the offers checked."
                : "Some listing details could not be refreshed because eBay or its request allowance was unavailable. Completed checks are shown; any recommendation compares only the offers checked."}</p>}
            <details className={styles.searchCoverage}><summary>What was checked</summary><p>{result.notice}</p><p>After eBay details arrive, AI checks the eligible offers with the lowest delivered prices first. It continues while another quoted offer could equal or beat the best supported total, through up to {AUTO_REVIEW_LIMIT} refreshed listings. Each review reads the title and up to 3 photos. The recommendation covers the offers checked in this search.</p></details>
            {!result.best && result.mode !== "discovery" && form.finish === "any" && <button type="button" className={styles.textButton} onClick={() => { setDetailsOpen(true); requestAnimationFrame(() => document.querySelector<HTMLSelectElement>('[name="card-finish"]')?.focus()); }}>Choose a finish to narrow the comparison ↑</button>}
            {lead && <ListingCard key={lead.id} listing={lead} best={freshResults && !busy && lead.match === "verified" && Boolean(ranked?.best)}
                recommendation={freshResults && !busy ? ranked?.best ? "best-supported" : "lowest-candidate" : null} review={reviewControls(lead)} onRefineSearch={refineSearch} />}
            {remaining.length > 0 && <div className={styles.candidates}><button type="button" className={styles.candidateToggle} aria-expanded={candidatesOpen} aria-controls="candidate-listings" onClick={() => setCandidatesOpen(!candidatesOpen)}><span>{remaining.length} other {remaining.length === 1 ? "offer" : "offers"}</span><span aria-hidden="true">{candidatesOpen ? "−" : "+"}</span></button>{candidatesOpen && <div id="candidate-listings" className={styles.otherListings}>{remaining.slice(0, shownCandidates).map(item => <ListingCard key={item.id} listing={item} discovery={result.mode === "discovery"} review={reviewControls(item)} onRefineSearch={refineSearch} />)}</div>}</div>}
            {!lead && !remaining.length && <div className={styles.noResults}><SearchIcon /><p>{result.priceRange ? "Try widening the price range or changing the condition to see more offers." : "Check the selected printing and condition, or search a shorter card name."}</p><button type="button" className={styles.textButton} onClick={() => searchField.current?.focus()}>Edit search ↑</button></div>}
            {candidatesOpen && remaining.length > shownCandidates && <button type="button" className={styles.textButton} onClick={() => setShownCandidates(value => value + 6)}>Show more offers ({shownCandidates} of {remaining.length} shown)</button>}
            <p className={styles.resultsFoot}>Prices are snapshots and may change. Confirm the photos, condition, shipping and tax on eBay before buying.{result.shippingDestination ? ` Shipping quoted for ${result.shippingDestination}.` : " Add a ZIP code for destination-specific shipping."}</p>
        </section>}
        {!result && !busy && !plan && <div className={styles.starters}><div className={styles.starterHeading}><h3>Start with a favorite</h3><span>Or search for any card above</span></div><div className={styles.exampleGrid}>{examples.map((example, index) => <button type="button" key={example.name} className={styles.example} onClick={() => { clearReviews(); setPlan(null); manualFields.current = new Set([...manualFields.current].filter(field => field === "minPrice" || field === "maxPrice")); setForm(previous => ({ ...initial, name: example.name, number: example.number, set: example.set, finish: example.finish, minPrice: previous.minPrice, maxPrice: previous.maxPrice })); setDetailsOpen(true); searchField.current?.focus(); }}><span className={`${styles.cardMark} ${styles[`mark${index}`]}`} aria-hidden="true">{index === 0 ? "ϟ" : index === 1 ? "✦" : "☾"}</span><span><strong>{example.label}</strong><small>{example.subtitle}</small></span><span className={styles.exampleArrow} aria-hidden="true">↗</span></button>)}</div></div>}
        <footer className={styles.method}><div><span className={styles.methodNumber}>01</span><p><strong>Match the card</strong><span>Set, number, condition and printing.</span></p></div><div><span className={styles.methodNumber}>02</span><p><strong>Count the full cost</strong><span>Item + quoted shipping, before tax.</span></p></div><div><span className={styles.methodNumber}>03</span><p><strong>Check the actual listing</strong><span>Seller details and a fresh price check.</span></p></div></footer>
        <p className={styles.footnote}>Independent collector’s tool. Not affiliated with Pokémon or eBay. No purchases or bids are placed here.</p>
    </section>;
}
