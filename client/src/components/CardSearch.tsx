import { useEffect, useRef, useState, type FormEvent } from "react";
import { fetchShippingDestination } from "../api";
import { SHIPPING_DESTINATION_REVISION, SHIPPING_DESTINATION_SAVED } from "./ShippingDestination";
import styles from "./CardSearch.module.css";
import { SearchListingCard as ListingCard, type ReviewState, type ReviewControls } from "./SearchListingCard";
import { AUTO_REVIEW_LIMIT, autoReviewListings, reviewCandidates, rankOffers, selectedReference, interpretationText, applyOfferRefresh, ListingReviewFailure } from "../search-workflow";
import type { CardSearchRequest, CardSearchResponse, SearchListing } from "../../../shared/card-search.ts";
import type { SearchPlan, CatalogChoice } from "../../../shared/search-plan.ts";
import { validShippingZip } from "../../../shared/shipping-zip.ts";
import type { ListingReview, ListingReviewMode, ListingOfferRefresh } from "../../../shared/listing-review.ts";
import type { DealEvaluation } from "../../../shared/deals.ts";
import type { ListingChatMessage, ListingChatResponse } from "../../../shared/listing-chat.ts";
import { stopPendingListingRequests, type GalleryLoadStates } from "../listing-request-cancellation.ts";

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
    const [phase, setPhase] = useState<"understanding" | "searching" | "reviewing" | "refreshing" | "assessing" | "comparing">("searching");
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
    const [reviewStates, setReviewStates] = useState<Record<string, ReviewState & { offerChecked?: boolean }>>({});
    const [reviewBusyIds, setReviewBusyIds] = useState<string[]>([]);
    const [reviewMode, setReviewMode] = useState<ListingReviewMode>("initial");
    const [heldShortlistIds, setHeldShortlistIds] = useState<string[] | null>(null);
    const [dealEvaluation, setDealEvaluation] = useState<DealEvaluation | null>(null);
    const chatRequests = useRef(new Map<string, AbortController>());
    const [galleryStates, setGalleryStates] = useState<GalleryLoadStates>({});
    const galleryRequests = useRef(new Map<string, AbortController>());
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
    const originalIntent = useRef<{ input: string; name: string } | null>(null);
    const planHeading = useRef<HTMLHeadingElement>(null);
    const budgetError = form.minPrice !== "" && form.maxPrice !== "" && Number(form.minPrice) > Number(form.maxPrice)
        ? "Maximum price must be at least the minimum price." : "";
    useEffect(() => () => { chatRequests.current.forEach(request => request.abort()); }, []);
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
        return () => { active = false; shipping.abort(); seq.current++; galleryRequests.current.forEach(request => request.abort()); controller.current?.abort(); reviewController.current?.abort(); reviewSequence.current++; window.removeEventListener(SHIPPING_DESTINATION_SAVED, saved); window.removeEventListener("focus", saved); window.removeEventListener("storage", storage); };
    }, []);
    function clearReviews() {
        chatRequests.current.forEach(request => request.abort()); chatRequests.current.clear(); setDealEvaluation(null);
        reviewController.current?.abort(); reviewController.current = null; reviewSequence.current++; setReviewBusyIds([]); setReviewStates({}); setResultCriteria(null);
        galleryRequests.current.forEach(request => request.abort()); galleryRequests.current.clear(); setGalleryStates({}); setHeldShortlistIds(null);
    }
    function update(key: keyof SearchInput, value: string) {
        clearReviews();
        if (key === "name") originalIntent.current = null;
        if (busy) { controller.current?.abort(); seq.current++; setBusy(false); }
        manualFields.current.add(key);
        if (["name", "number", "set"].includes(key)) { setPlan(null); setSelectedCatalogId(null); setChoicesOpen(true); }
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
        originalIntent.current = { input: plan.input, name: next.name };
        clearReviews(); setPlan(selectedPlan); setForm(next); setChoicesOpen(false); setSelectedCatalogId(card.catalogId); setDetailsOpen(needsFinish);
        if (needsFinish) {
            if (busy) { controller.current?.abort(); seq.current++; setBusy(false); }
            requestAnimationFrame(() => searchForm.current?.querySelector<HTMLSelectElement>('[name="card-finish"]')?.focus());
        } else void search(undefined, true, { fields: next, plan: selectedPlan });
    }
    async function search(event?: FormEvent, confirmCatalogFallback = false, selection?: { fields: SearchInput; plan: SearchPlan }) {
        event?.preventDefault();
        const input = selection?.fields ?? form;
        if (!input.name.trim() || busy && !selection) return;
        maxPriceField.current?.setCustomValidity(budgetError);
        if (searchForm.current && !searchForm.current.reportValidity()) return;
        clearReviews(); setCompletion(null); setReviewProgress({ completed: 0, total: 0 }); setAutoReviewNote("");
        if (selectedCatalogId || plan?.choices.length === 1) setChoicesOpen(false);
        controller.current?.abort();
        const request = new AbortController(); controller.current = request;
        const current = ++seq.current;
        setBusy(true); setError(""); setSearchStopped(false); setResult(null); setDestinationChanged(false); setCandidatesOpen(false); setShownCandidates(6);
        let body = { ...input, year: selection?.plan.year ?? 0, name: input.name.trim(), number: input.number.trim(), set: input.set.trim() };
        setSubmitted(JSON.stringify(input));
        requestAnimationFrame(() => statusPanel.current?.scrollIntoView({ block: "nearest", behavior: "auto" }));
        try {
            // Every submitted search is interpreted by AI, including repeated
            // names and manually completed fields. A catalog selection only
            // continues the already-interpreted search that opened its picker.
            if (!selection) {
                setPhase("understanding");
                const overrides = Object.fromEntries(Object.entries(body).filter(([key, value]) => key !== "name" &&
                    (manualFields.current.has(key as keyof SearchInput) || key === "grade" && body.grader !== "raw" || value !== initial[key as keyof SearchInput])));
                const understood = await fetch("/api/card-search/interpret", { method: "POST", headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" },
                    body: JSON.stringify({ input: interpretationText(originalIntent.current, body.name), overrides }), signal: request.signal });
                const prepared: SearchPlan & { error?: string } = await understood.json();
                if (!understood.ok) throw new Error(prepared.error || "Could not understand this card description. Your search details are preserved; try again.");
                if (current !== seq.current || request.signal.aborted) return;
                originalIntent.current = { input: prepared.input, name: prepared.criteria.name };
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
                if (prepared.requiresReview && (!confirmCatalogFallback || prepared.catalogStatus === "ambiguous")) {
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
            const collected: Record<string, ReviewState & { offerChecked?: boolean }> = {};
            let partialReview = false;
            if (body.set && body.number) {
                const queue = reviewCandidates(data, body);
                setReviewProgress({ completed: 0, total: queue.length });
                if (queue.length) {
                    setPhase("reviewing");
                    setReviewMode("initial");
                    try {
                        const completed = await autoReviewListings(queue, listing => requestReview(listing, data.searchId, body, request.signal),
                            (listing, review, completed) => {
                                if (current !== seq.current) return;
                                collected[listing.id] = { result: review };
                                setReviewStates(previous => ({ ...previous, [listing.id]: { result: review } }));
                                setReviewBusyIds(previous => previous.filter(id => id !== listing.id));
                                setReviewProgress({ completed, total: queue.length });
                            }, listing => { if (current === seq.current) setReviewBusyIds(previous => [...previous, listing.id]); }, request.signal, data);
                        setReviewProgress({ completed, total: completed });
                    } catch (cause) {
                        if (request.signal.aborted || current !== seq.current) return;
                        const message = cause instanceof Error ? cause.message : "Automatic review could not finish.";
                        if (cause instanceof ListingReviewFailure) setReviewStates(previous => ({ ...previous, [cause.listingId]: { error: message } }));
                        setAutoReviewNote("Automatic review stopped. The available listings are still shown; remaining photos were not reviewed.");
                        partialReview = true;
                    } finally { if (current === seq.current) setReviewBusyIds([]); }
                } else setAutoReviewNote("No suitable listing photos were available for automatic review.");
            } else setAutoReviewNote("Choose a set and card number for automatic comparison of the same printing.");
            if (current !== seq.current || request.signal.aborted) return;
            // A failed provider/accounting stage must not launch another paid stage.
            const finalists = partialReview ? [] : rankOffers(data, collected, body as unknown as CardSearchRequest, false).provisional;
            if (finalists.length) {
                setPhase("assessing"); setReviewMode("deep"); setReviewProgress({ completed: 0, total: finalists.length });
                try {
                    await autoReviewListings(finalists, async listing => {
                        const existing = collected[listing.id]!.result!;
                        return existing.mode === "deep" ? existing : requestReview(listing, data.searchId, body, request.signal, "deep");
                    }, (listing, review, completed) => {
                        collected[listing.id] = { result: review };
                        if (current === seq.current && !request.signal.aborted) {
                            setReviewStates(previous => ({ ...previous, [listing.id]: { result: review } }));
                            setReviewBusyIds(previous => previous.filter(id => id !== listing.id)); setReviewProgress({ completed, total: finalists.length });
                        }
                    }, listing => { if (current === seq.current) setReviewBusyIds(previous => [...previous, listing.id]); }, request.signal, data);
                } catch (cause) {
                    partialReview = true;
                    if (current === seq.current && !request.signal.aborted) setAutoReviewNote(cause instanceof Error ? cause.message : "Condition assessment stopped. Completed evidence is retained.");
                }
                finally { if (current === seq.current) setReviewBusyIds([]); }
                if (current !== seq.current || request.signal.aborted) return;
                if (partialReview) { setCompletion("partial"); return; }
                setPhase("refreshing");
                let refreshCursor = 0;
                await Promise.all(Array.from({ length: Math.min(4, finalists.length) }, async () => {
                    while (!partialReview && !request.signal.aborted && refreshCursor < finalists.length) {
                        const listing = finalists[refreshCursor++]!;
                        try {
                            const refresh = await refreshOffer(listing.id, data.searchId, body, request.signal);
                            const checked = applyOfferRefresh(collected[listing.id]!.result!, refresh); collected[listing.id] = checked;
                            if (current === seq.current && !request.signal.aborted) setReviewStates(previous => ({ ...previous, [listing.id]: checked }));
                        } catch { partialReview = true; collected[listing.id] = { ...collected[listing.id], offerChecked: false }; }
                    }
                }));
                if (current !== seq.current || request.signal.aborted) return;
                if (partialReview) {
                    setAutoReviewNote("Current offer checks could not all finish. Completed assessments and listings are retained.");
                    setCompletion("partial"); return;
                }
                setPhase("comparing");
                try {
                    const evaluation = await compareDeals(data, body, finalists.filter(listing => collected[listing.id]?.offerChecked).map(listing => listing.id), request.signal);
                    if (current === seq.current && !request.signal.aborted) setDealEvaluation(evaluation);
                } catch (cause) {
                    partialReview = true;
                    if (current === seq.current && !request.signal.aborted) setAutoReviewNote(cause instanceof Error ? cause.message : "Deal comparison could not finish. Your reviewed listings are available below.");
                }
            }
            if (current !== seq.current || request.signal.aborted) return;
            setCompletion(data.partialReason || partialReview ? "partial" : "complete");
            requestAnimationFrame(() => resultsHeading.current?.focus({ preventScroll: true }));
        } catch (cause) {
            if (current === seq.current && !request.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not reach the app. Try again.");
        } finally { if (current === seq.current) setBusy(false); }
    }
    function cancel() {
        controller.current?.abort(); seq.current++;
        stopPendingListingRequests(galleryRequests.current, chatRequests.current, setGalleryStates);
        setBusy(false); setReviewBusyIds([]); setError(""); setCompletion(null); setSearchStopped(true);
    }
    async function requestReview(listing: Listing, searchId: string, criteria: unknown, signal: AbortSignal, mode: ListingReviewMode = "initial"): Promise<ListingReview> {
        const response = await fetch("/api/card-search/review", { method: "POST", headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" },
            body: JSON.stringify({ listingId: listing.id, searchId, criteria, mode }), signal });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "The AI review could not finish. The listings remain available.");
        if (data.listingId !== listing.id || !["likely-match", "conflicting-evidence", "unclear"].includes(data.verdict) || !Array.isArray(data.observations) || !Array.isArray(data.warnings) || !Array.isArray(data.photos))
            throw new Error("The AI review returned an unexpected result. The listing is unchanged.");
        return data;
    }
    async function refreshOffer(listingId: string, searchId: string, criteria: unknown, signal: AbortSignal): Promise<ListingOfferRefresh> {
        const response = await fetch("/api/card-search/refresh", { method: "POST", headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" },
            body: JSON.stringify({ listingId, searchId, criteria }), signal });
        const data = await response.json();
        if (!response.ok || data.listingId !== listingId || !data.refreshedTerms) throw new Error(data.error || "Could not confirm the current offer.");
        return data;
    }
    async function compareDeals(data: SearchResult, criteria: unknown, listingIds: string[], signal: AbortSignal): Promise<DealEvaluation | null> {
        if (!listingIds.length) return null;
        const response = await fetch("/api/card-search/deals", { method: "POST", headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" },
            body: JSON.stringify({ searchId: data.searchId, criteria, listingIds }), signal });
        const evaluation = await response.json();
        if (!response.ok || evaluation.searchId !== data.searchId || !Array.isArray(evaluation.recommendations)) throw new Error(evaluation.error || "The deal comparison could not finish. Reviewed listings remain available.");
        return evaluation;
    }
    async function askAboutListing(listing: Listing, question: string, history: ListingChatMessage[]): Promise<ListingChatResponse> {
        if (!result || !freshResults) throw new Error("Search again before asking about this listing.");
        const fingerprint = reviewStates[listing.id]?.result?.sourceFingerprint;
        if (!fingerprint || fingerprint !== listing.sourceFingerprint) throw new Error("Review the updated listing before asking about this copy.");
        chatRequests.current.get(listing.id)?.abort();
        const request = new AbortController(), current = seq.current; chatRequests.current.set(listing.id, request);
        try {
            const response = await fetch("/api/card-search/chat", { method: "POST", headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" },
                body: JSON.stringify({ listingId: listing.id, searchId: result.searchId, question, history: history.slice(-8) }), signal: request.signal });
            const answer = await response.json();
            if (current !== seq.current || request.signal.aborted) throw new Error("The selected search changed.");
            if (!response.ok || answer.listingId !== listing.id || typeof answer.answer !== "string" || !Array.isArray(answer.photoIndices)) throw new Error(answer.error || "The card answer could not finish.");
            if (answer.sourceFingerprint !== fingerprint) throw new Error("The listing evidence changed. Refresh its review before asking about this copy.");
            return answer;
        } finally { if (chatRequests.current.get(listing.id) === request) chatRequests.current.delete(listing.id); }
    }
    async function loadListingDetails(listing: Listing, force = false) {
        if (!result || !resultCriteria || destinationChanged || galleryRequests.current.has(listing.id)) return;
        if (!force && listing.detailStatus === "refreshed" && listing.images?.length && Date.now() - Date.parse(listing.detailsCheckedAt ?? listing.checkedAt) < 300_000) return;
        const request = new AbortController(), current = seq.current;
        galleryRequests.current.set(listing.id, request); setGalleryStates(previous => ({ ...previous, [listing.id]: { loading: true } }));
        try {
            const response = await fetch("/api/card-search/details", { method: "POST", headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" },
                body: JSON.stringify({ listingId: listing.id, searchId: result.searchId, criteria: resultCriteria }), signal: request.signal });
            const data: SearchListing & { error?: string } = await response.json();
            if (!response.ok || data.id !== listing.id || !Array.isArray(data.images)) throw new Error(data.error || "The seller gallery could not load. Try again.");
            if (current !== seq.current || request.signal.aborted) return;
            setResult(previous => previous && ({ ...previous, verified: previous.verified.map(item => item.id === data.id ? data : item), candidates: previous.candidates.map(item => item.id === data.id ? data : item) }));
            setReviewStates(previous => {
                const entry = previous[data.id];
                if (!entry?.result) return previous;
                const changed = entry.result.sourceFingerprint !== data.sourceFingerprint;
                const terms = entry.result.refreshedTerms;
                if (!changed && terms && terms.price === data.price && terms.shipping === data.shipping && terms.total === data.total) return previous;
                return { ...previous, [data.id]: { ...entry, offerChecked: false, result: { ...entry.result,
                    refreshedTerms: undefined, ...(changed && { conditionAssessment: undefined, photos: [], reviewStatus: "insufficient-evidence" as const }), eligibleForComparison: changed ? false : entry.result.eligibleForComparison,
                    warnings: [...entry.result.warnings, ...(changed ? ["Seller details changed. Review this copy again."] : [])], remainingQuestions: [...(entry.result.remainingQuestions ?? []), ...(changed ? ["Seller details changed. Review this copy again."] : [])] } } };
            });
            setGalleryStates(previous => ({ ...previous, [listing.id]: {} }));
        } catch (cause) {
            if (current === seq.current && !request.signal.aborted) setGalleryStates(previous => ({ ...previous, [listing.id]: { error: cause instanceof Error ? cause.message : "Could not load photos." } }));
        } finally { if (galleryRequests.current.get(listing.id) === request) galleryRequests.current.delete(listing.id); }
    }
    async function reviewListing(listing: Listing, mode: ListingReviewMode = "initial") {
        if (!result || !resultCriteria || busy || destinationChanged || reviewController.current) return;
        const request = new AbortController(); reviewController.current = request;
        const current = ++reviewSequence.current;
        setHeldShortlistIds(rankOffers(result, reviewStates, resultCriteria as unknown as CardSearchRequest, true, dealEvaluation ?? undefined).recommendations.map(pick => pick.listing.id));
        setReviewBusyIds([listing.id]); setReviewMode(mode); setReviewStates(previous => ({ ...previous, [listing.id]: { ...previous[listing.id], error: undefined, stopped: false } }));
        try {
            const data = await requestReview(listing, result.searchId, resultCriteria, request.signal, mode);
            if (current !== reviewSequence.current || request.signal.aborted) return;
            if (["invalid-response", "no-usable-photos"].includes(data.analysisOutcome ?? "") && data.sourceFingerprint === reviewStates[listing.id]?.result?.sourceFingerprint)
                throw new Error("The assessment could not finish. Your previous assessment is retained.");
            setReviewStates(previous => ({ ...previous, [listing.id]: { result: data } }));
            const refreshed = await refreshOffer(listing.id, result.searchId, resultCriteria, request.signal);
            if (current !== reviewSequence.current || request.signal.aborted) return;
            const updated = { ...reviewStates, [listing.id]: applyOfferRefresh(data, refreshed) };
            setReviewStates(updated);
            await loadListingDetails(listing, true);
            const ids = rankOffers(result, updated, resultCriteria as unknown as CardSearchRequest, false).provisional
                .filter(item => updated[item.id]?.result?.mode === "deep").map(item => item.id);
            const evaluation = await compareDeals(result, resultCriteria, ids, request.signal);
            if (current === reviewSequence.current && !request.signal.aborted) setDealEvaluation(evaluation);
        } catch (cause) {
            if (current === reviewSequence.current && !request.signal.aborted)
                setReviewStates(previous => ({ ...previous, [listing.id]: { ...previous[listing.id], error: cause instanceof Error ? cause.message : "Could not reach the AI review. Try again." } }));
        } finally {
            if (current === reviewSequence.current) { reviewController.current = null; setReviewBusyIds([]); setHeldShortlistIds(null); }
        }
    }
    function stopReview() {
        reviewController.current?.abort(); reviewController.current = null; reviewSequence.current++;
        setReviewStates(previous => Object.fromEntries(Object.entries(previous).map(([id, state]) => [id, reviewBusyIds.includes(id) ? { ...state, stopped: true } : state])));
        setReviewBusyIds([]); setHeldShortlistIds(null);
    }
    function reviewControls(listing: Listing): ReviewControls {
        return { state: reviewStates[listing.id], loading: reviewBusyIds.includes(listing.id), loadingMode: reviewMode,
            disabled: busy || reviewBusyIds.length > 0 || !resultCriteria || destinationChanged,
            onReview: () => void reviewListing(listing, "deep"), onStop: busy ? cancel : stopReview,
            onLoadDetails: () => void loadListingDetails(listing), detailsLoading: galleryStates[listing.id]?.loading, detailsError: galleryStates[listing.id]?.error };
    }
    function refineSearch(field: "edition" | "finish") {
        setDetailsOpen(true);
        requestAnimationFrame(() => searchForm.current?.querySelector<HTMLSelectElement>(`[name="card-${field}"]`)?.focus());
    }
    const changed = result && submitted !== JSON.stringify(form);
    const ranked = result ? rankOffers(result, reviewStates, resultCriteria as unknown as CardSearchRequest | null, true, dealEvaluation ?? undefined) : null;
    const freshResults = Boolean(resultCriteria) && !changed && !destinationChanged;
    const recommendations = freshResults && !busy ? heldShortlistIds ? heldShortlistIds.flatMap(id => {
        const listing = ranked?.rows.find(item => item.id === id);
        return listing ? [{ listing, label: ranked?.recommendations.find(pick => pick.listing.id === id)?.label ?? null }] : [];
    }) : ranked?.recommendations ?? [] : [];
    const remaining = ranked?.rows.filter(item => !recommendations.some(pick => pick.listing.id === item.id)) ?? [];
    const selectedCard = selectedReference(plan, selectedCatalogId, form);
    const conditionLabel = form.grader === "raw" ? ({ "near-mint": "Near mint", "lightly-played": "Lightly played", any: "Any condition" }[form.condition] ?? form.condition) : `${form.grader} ${form.grade}`;
    const editionLabel = { any: "Any edition", unlimited: "Unlimited", "first-edition": "1st Edition", shadowless: "Shadowless" }[form.edition] ?? form.edition;
    return <section className={styles.root} aria-label="Pokémon card search">
        <div className={styles.intro}>
            <p className={styles.eyebrow}><span className={styles.eyebrowLine} /> YOUR NEXT FIND · EBAY US</p>
            <h2>Find your card.<br /><span>Find the best deal.</span></h2>
            <p className={styles.description}>Compare condition, seller photos and the full price.</p>
        </div>
        <form ref={searchForm} className={styles.searchPanel} onSubmit={event => void search(event)} aria-busy={busy}>
            <label className={styles.searchLabel} htmlFor="card-name">Which Pokémon card are you looking for?</label>
            <div className={styles.searchRow}>
                <div className={styles.searchInput}><SearchIcon /><input id="card-name" ref={searchField} name="card-name" autoComplete="off" placeholder="Try 1999 Charizard holo…" maxLength={240} required value={form.name} onChange={event => update("name", event.target.value)} /></div>
                <button className={styles.searchButton} disabled={busy} type="submit">{busy ? phase === "understanding" ? "Finding your card…" : phase === "reviewing" ? "Confirming cards…" : phase === "assessing" ? "Assessing condition…" : phase === "refreshing" ? "Confirming prices…" : phase === "comparing" ? "Choosing deals…" : "Searching eBay…" : "Find deals"}<span aria-hidden="true">{busy ? "" : "→"}</span></button>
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
        <div ref={statusPanel} data-state={busy ? "running" : completion ?? undefined} className={busy ? styles.progressPanel : styles.completionPanel} role="status" aria-live="polite" aria-atomic="true">
            {busy ? <><span className={styles.spinner} aria-hidden="true" /><div><strong>{phase === "understanding" ? "Finding your card" : phase === "searching" ? "Searching current eBay offers" : phase === "refreshing" ? "Confirming current prices" : phase === "comparing" ? "Choosing the best deals for the money" : phase === "assessing" ? `Assessing condition · ${reviewProgress.completed} of ${reviewProgress.total}` : `Confirming cards · ${reviewProgress.completed} of ${reviewProgress.total}`}</strong>
                <p>{phase === "understanding" ? "Reading your description and checking the catalog." : phase === "searching" ? "Comparing item prices, delivery costs and seller details." : phase === "refreshing" ? "Checking the latest price, availability and delivery." : phase === "reviewing" ? "Checking the card, release and edition before assessing condition." : phase === "assessing" ? "Inspecting seller photos for condition, wear and one estimated grade." : "Comparing assessed quality and delivered price to choose your deals."} <span aria-hidden="true">{elapsed}s elapsed</span></p></div><button type="button" className={styles.textButton} onClick={cancel}>Stop search</button></>
                : result && completion && freshResults ? <><span aria-hidden="true">{completion === "complete" ? "✓" : "!"}</span><div><strong>{completion === "complete" ? "Search complete" : "Search finished with partial results"}</strong><p>{result.searched} listings scanned · {result.detailChecks} detail checks · {Object.values(reviewStates).filter(entry => entry.result).length} listings checked by AI</p></div></> : null}
        </div>
        {searchStopped && <p className={styles.notice} role="status">Search stopped. Any results below are partial; you can search again.</p>}
        {error && <div className={styles.error} role="alert"><strong>Search update</strong><p>{error}</p>{!busy && <button type="button" className={styles.textButton} onClick={() => void search()}>Try search again</button>}</div>}
        {result && <section className={styles.results} aria-label="Search results">
            <div className={styles.resultsHeader}><div><p className={styles.eyebrow}>THE SHORTLIST</p><h2 ref={resultsHeading} tabIndex={-1}>{busy ? "Comparing current offers" : !freshResults ? "Previous search results" : ranked?.recommendations.length ? "Your reviewed offers" : remaining.length ? "Available offers" : "No matching offer in this search"}</h2><p>{result.query}</p></div><p className={styles.timestamp}>Checked {time(result.checkedAt)}<br />{result.searched} listings scanned · {result.detailChecks} detail checks</p></div>
            {(changed || destinationChanged || !resultCriteria) && <p className={styles.notice} role="status">{destinationChanged ? "Shipping destination changed." : "Your search details have changed."} Search again for updated results.</p>}
            {result.priceRange && <p className={styles.appliedBudget}>Price range: {priceRangeLabel(result.priceRange)} total · before tax</p>}
            <p className={styles.resultNotice}>{!freshResults ? "These results belong to the previous search. Search again to compare your updated selection." : ranked?.recommendations.length ? "Compare the total price and AI-assessed condition. Recommended offers have a current price check." : busy ? "Offers appear as the search continues. Your reviewed shortlist will follow." : remaining.length ? "No offer has enough confirmed photo evidence and current terms for the shortlist yet. Open a listing to explore its photos and assessment." : "No listing met the selected card and price requirements in the checked results."}</p>
            {autoReviewNote && <p className={styles.autoReviewNote}>{autoReviewNote}</p>}
            {result.partialReason && <p className={styles.notice} role="status">{result.partialReason === "detail-time-limit"
                ? "Some eBay details took longer than this search allows. Completed results are shown; open another offer to load its gallery."
                : "Some listing details could not be refreshed because eBay or its request allowance was unavailable. Completed checks are shown; any recommendation compares only the offers checked."}</p>}
            <details className={styles.searchCoverage}><summary>What was checked</summary><p>{result.notice}</p><p>AI first checks card identity on up to {AUTO_REVIEW_LIMIT} refreshed listings across prices and seller condition claims. Promising copies then receive a separate condition assessment before the final deal comparison. Reviews use available photos within the image payload limit; the complete seller gallery remains available. This shortlist compares the current offers checked in your search.</p>{dealEvaluation?.notice && <p>{dealEvaluation.notice}</p>}</details>
            {!result.best && result.mode !== "discovery" && form.finish === "any" && <button type="button" className={styles.textButton} onClick={() => { setDetailsOpen(true); requestAnimationFrame(() => document.querySelector<HTMLSelectElement>('[name="card-finish"]')?.focus()); }}>Choose a finish to narrow the comparison ↑</button>}
            <div className={styles.otherListings}>{recommendations.map(({ listing, label }) => <ListingCard key={listing.id} listing={listing} recommendation={label} whyThisPick={dealEvaluation?.recommendations.find(pick => pick.listingId === listing.id)?.reason} review={reviewControls(listing)} onRefineSearch={refineSearch} onAsk={(question, history) => askAboutListing(listing, question, history)} chatDisabled={!freshResults || busy || reviewBusyIds.includes(listing.id) || !reviewStates[listing.id]?.result || listing.sourceFingerprint !== reviewStates[listing.id]?.result?.sourceFingerprint} />)}</div>
            {freshResults && recommendations.length > 0 && !!dealEvaluation?.marketComparisons.length && <details className={styles.searchCoverage}>
                <summary>Recent sales for this printing</summary>
                <p>Certified PSA and CGC copies are separate comparisons. An AI estimate does not make an ungraded copy a certified card.</p>
                {dealEvaluation.marketComparisons.map(comparison => <section key={`${comparison.grader}-${comparison.grade}`} aria-label={comparison.label}>
                    <h3>{comparison.label} · {money(comparison.median)} median</h3>
                    <p>{comparison.sampleSize} recorded sales · last {comparison.periodDays} days · checked {time(comparison.checkedAt)}</p>
                    <p>{comparison.note}</p>
                    <ul>{comparison.sales.slice(0, 3).map(sale => <li key={sale.id}><a href={sale.url} target="_blank" rel="noopener noreferrer">{money(sale.price)} · {new Date(sale.soldAt).toLocaleDateString()} · {sale.title}</a></li>)}</ul>
                </section>)}
            </details>}
            {remaining.length > 0 && <div className={styles.candidates}><button type="button" className={styles.candidateToggle} aria-expanded={candidatesOpen} aria-controls="candidate-listings" onClick={() => setCandidatesOpen(!candidatesOpen)}><span>{remaining.length} {recommendations.length ? "other " : ""}{remaining.length === 1 ? "offer" : "offers"}</span><span aria-hidden="true">{candidatesOpen ? "−" : "+"}</span></button>{candidatesOpen && <div id="candidate-listings" className={styles.otherListings}>{remaining.slice(0, shownCandidates).map(item => <ListingCard key={item.id} listing={item} discovery={result.mode === "discovery"} recommendation={null} review={reviewControls(item)} onRefineSearch={refineSearch} onAsk={(question, history) => askAboutListing(item, question, history)} chatDisabled={!freshResults || busy || reviewBusyIds.includes(item.id) || !reviewStates[item.id]?.result || item.sourceFingerprint !== reviewStates[item.id]?.result?.sourceFingerprint} chatDisabledReason="Review this listing to ask about its photos and condition." />)}</div>}</div>}
            {!recommendations.length && !remaining.length && <div className={styles.noResults}><SearchIcon /><p>{result.priceRange ? "Try widening the price range or changing the condition to see more offers." : "Check the selected printing and condition, or search a shorter card name."}</p><button type="button" className={styles.textButton} onClick={() => searchField.current?.focus()}>Edit search ↑</button></div>}
            {candidatesOpen && remaining.length > shownCandidates && <button type="button" className={styles.textButton} onClick={() => setShownCandidates(value => value + 6)}>Show more offers ({shownCandidates} of {remaining.length} shown)</button>}
            <p className={styles.resultsFoot}>Prices are snapshots and may change. Confirm the photos, condition, shipping and tax on eBay before buying.{result.shippingDestination ? ` Shipping quoted for ${result.shippingDestination}.` : " Add a ZIP code for destination-specific shipping."}</p>
        </section>}
        {!result && !busy && !plan && <div className={styles.starters}><div className={styles.starterHeading}><h3>Start with a favorite</h3><span>Or search for any card above</span></div><div className={styles.exampleGrid}>{examples.map((example, index) => <button type="button" key={example.name} className={styles.example} onClick={() => { clearReviews(); setPlan(null); originalIntent.current = null; manualFields.current = new Set([...manualFields.current].filter(field => field === "minPrice" || field === "maxPrice")); setForm(previous => ({ ...initial, name: example.name, number: example.number, set: example.set, finish: example.finish, minPrice: previous.minPrice, maxPrice: previous.maxPrice })); setDetailsOpen(true); searchField.current?.focus(); }}><span className={`${styles.cardMark} ${styles[`mark${index}`]}`} aria-hidden="true">{index === 0 ? "ϟ" : index === 1 ? "✦" : "☾"}</span><span><strong>{example.label}</strong><small>{example.subtitle}</small></span><span className={styles.exampleArrow} aria-hidden="true">↗</span></button>)}</div></div>}
        <footer className={styles.method}><div><span className={styles.methodNumber}>01</span><p><strong>Match the card</strong><span>Set, number, condition and printing.</span></p></div><div><span className={styles.methodNumber}>02</span><p><strong>Count the full cost</strong><span>Item + quoted shipping, before tax.</span></p></div><div><span className={styles.methodNumber}>03</span><p><strong>Check the actual listing</strong><span>Seller details and a fresh price check.</span></p></div></footer>
        <details className={styles.searchCoverage}><summary>About AI reviews</summary><p>AI condition and estimated grades describe what is visible in seller photos. They are not professional grades or authentication, and hidden wear can affect the actual condition. Certified slab grades are shown separately. Recommended copies receive automatic identity and condition checks before the final deal comparison.</p></details>
        <p className={styles.footnote}>Independent collector’s tool. Not affiliated with Pokémon or eBay. No purchases or bids are placed here.</p>
    </section>;
}
