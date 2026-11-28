import { useEffect, useRef, useState, type FormEvent } from "react";
import { fetchShippingDestination } from "../api";
import { SHIPPING_DESTINATION_REVISION, SHIPPING_DESTINATION_SAVED } from "./ShippingDestination";
import styles from "./CardSearch.module.css";
import { SearchListingCard as ListingCard, type ReviewState, type ReviewControls } from "./SearchListingCard";
import { rankOffers, selectedReference, interpretationText, excludedReview, type ReviewEntry } from "../search-workflow";
import { runDealWorkflow, applyListingSnapshot, type PrintingGroup, type WorkflowStatus } from "../deal-workflow.ts";
import { SearchRequestFailure } from "../../../shared/search-failure.ts";
import { searchBatches } from "../search-stream.ts";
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
const initial: SearchInput = { name: "", number: "", set: "", finish: "any", condition: "any", grader: "raw", grade: "9", edition: "any", minPrice: "", maxPrice: "" };
function fieldsFor(criteria: CardSearchRequest): SearchInput {
    return { ...initial, ...criteria, number: criteria.number ?? "", set: criteria.set ?? "", grade: criteria.grade || initial.grade,
        minPrice: criteria.minPrice == null ? "" : String(criteria.minPrice), maxPrice: criteria.maxPrice == null ? "" : String(criteria.maxPrice) } as SearchInput;
}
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
    const [completion, setCompletion] = useState<WorkflowStatus | null>(null);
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
    const [, setReviewMode] = useState<ListingReviewMode>("initial");
    const [printingGroups, setPrintingGroups] = useState<PrintingGroup[]>([]);
    const workflow = useRef<{ data: SearchResult; criteria: CardSearchRequest; reviews: Record<string, ReviewEntry> } | null>(null);
    const [dealEvaluation, setDealEvaluation] = useState<DealEvaluation | null>(null);
    const chatRequests = useRef(new Map<string, AbortController>());
    const [galleryStates, setGalleryStates] = useState<GalleryLoadStates>({});
    const galleryRequests = useRef(new Map<string, AbortController>());
    const [resultCriteria, setResultCriteria] = useState<(SearchInput & { year: number }) | null>(null);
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
    const printingHeading = useRef<HTMLHeadingElement>(null);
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
        return () => { active = false; shipping.abort(); seq.current++; galleryRequests.current.forEach(request => request.abort()); controller.current?.abort(); window.removeEventListener(SHIPPING_DESTINATION_SAVED, saved); window.removeEventListener("focus", saved); window.removeEventListener("storage", storage); };
    }, []);
    function clearReviews() {
        chatRequests.current.forEach(request => request.abort()); chatRequests.current.clear(); setDealEvaluation(null);
        setReviewBusyIds([]); setReviewStates({}); setResultCriteria(null); workflow.current = null; setPrintingGroups([]);
        galleryRequests.current.forEach(request => request.abort()); galleryRequests.current.clear(); setGalleryStates({});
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
        } else void search(undefined, { fields: next, plan: selectedPlan });
    }
    async function search(event?: FormEvent, selection?: { fields: SearchInput; plan: SearchPlan }) {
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
                if (prepared.requiresReview) {
                    setDetailsOpen(prepared.catalogStatus !== "ambiguous");
                    requestAnimationFrame(() => planHeading.current?.focus({ preventScroll: true }));
                    return;
                }
                setDetailsOpen(false);
                body = { ...next, year: prepared.year ?? 0 };
            }
            setPhase("searching");
            const response = await fetch("/api/card-search", { method: "POST", headers: { "Content-Type": "application/json", "Accept": "application/x-ndjson", "X-Pokemon-Flipper": "1" }, body: JSON.stringify(body), signal: request.signal });
            const batches = searchBatches(response, request.signal);
            const first = await batches.next();
            if (first.done) throw new Error("The search returned no result.");
            const data = first.value;
            if (current !== seq.current || request.signal.aborted) return;
            setResult(data); setResultCriteria({ ...body }); setCandidatesOpen(false);
            try { await executeWorkflow(data, body as unknown as CardSearchRequest, request, current, undefined, batches); }
            finally { await batches.return(undefined); }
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
        if (!response.ok) throw new SearchRequestFailure(data.error || "This listing could not be assessed.", data.failureScope === "search" ? "search" : "listing");
        if (data.listingId !== listing.id || data.listingSnapshot && data.listingSnapshot.id !== listing.id || !["likely-match", "conflicting-evidence", "unclear"].includes(data.verdict) || !Array.isArray(data.observations) || !Array.isArray(data.warnings) || !Array.isArray(data.photos))
            throw new Error("The photo check returned an unexpected result. The listing is unchanged.");
        return data;
    }
    async function refreshOffer(listingId: string, searchId: string, criteria: unknown, signal: AbortSignal): Promise<ListingOfferRefresh> {
        const response = await fetch("/api/card-search/refresh", { method: "POST", headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" },
            body: JSON.stringify({ listingId, searchId, criteria }), signal });
        const data = await response.json();
        if (!response.ok || data.listingId !== listingId || !data.refreshedTerms) throw new SearchRequestFailure(data.error || "Could not confirm the current listing price and availability.", data.failureScope === "search" ? "search" : "listing");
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
        if (!force && listing.detailStatus === "refreshed" && listing.images?.length && !listing.images.some(url => /\/s-l(?:[1-9]\d{0,2}|1[0-5]\d{2})\./.test(url)) && Date.now() - Date.parse(listing.detailsCheckedAt ?? listing.checkedAt) < 300_000) return;
        const request = new AbortController(), current = seq.current;
        galleryRequests.current.set(listing.id, request); setGalleryStates(previous => ({ ...previous, [listing.id]: { loading: true } }));
        try {
            const response = await fetch("/api/card-search/details", { method: "POST", headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" },
                body: JSON.stringify({ listingId: listing.id, searchId: result.searchId, criteria: resultCriteria }), signal: request.signal });
            const data: SearchListing & { error?: string } = await response.json();
            if (!response.ok || data.id !== listing.id || !Array.isArray(data.images)) throw new Error(data.error || "The seller gallery could not load. Try again.");
            if (current !== seq.current || request.signal.aborted) return;
            setResult(previous => previous && applyListingSnapshot(previous, data));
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
    async function executeWorkflow(data: SearchResult, criteria: CardSearchRequest, request: AbortController, current: number, selected?: PrintingGroup, incoming?: AsyncIterable<CardSearchResponse>, retried = false): Promise<void> {
        const active = () => current === seq.current && !request.signal.aborted;
        const saved = workflow.current?.data.searchId === data.searchId ? workflow.current.reviews : {};
        workflow.current = { data, criteria, reviews: saved };
        const outcome = await runDealWorkflow(data, criteria, {
            review: (listing, target, mode, signal) => requestReview(listing, data.searchId, target, signal, mode),
            refresh: (listing, target, signal) => refreshOffer(listing.id, data.searchId, target, signal),
            compare: (target, ids, signal) => compareDeals(data, target, ids, signal),
        }, {
            received: batch => { if (active()) {
                const retained = workflow.current?.reviews ?? saved;
                let merged = batch;
                for (const entry of Object.values(retained)) if (entry.result?.listingSnapshot) merged = applyListingSnapshot(merged, entry.result.listingSnapshot);
                setResult(merged);
                workflow.current = { data: merged, criteria, reviews: retained };
            } },
            phase: (value, total) => { if (active()) { setPhase(value); setReviewMode(value === "reviewing" ? "initial" : "deep"); setReviewBusyIds([]); setReviewProgress({ completed: 0, total }); } },
            started: id => { if (active()) setReviewBusyIds(previous => [...previous, id]); },
            reviewed: (id, entry, completed) => { if (active()) {
                setReviewStates(previous => ({ ...previous, [id]: entry }));
                const snapshot = entry.result?.listingSnapshot;
                if (snapshot) setResult(previous => previous?.searchId === data.searchId ? applyListingSnapshot(previous, snapshot) : previous);
                setReviewBusyIds(previous => previous.filter(value => value !== id));
                setReviewProgress(previous => ({ ...previous, completed }));
                const retained = workflow.current?.data.searchId === data.searchId ? workflow.current : { data, criteria, reviews: saved };
                workflow.current = { ...retained, data: snapshot ? applyListingSnapshot(retained.data, snapshot) : retained.data,
                    reviews: { ...retained.reviews, [id]: entry } };
            } },
            resolved: group => { if (active()) {
                const retained = workflow.current?.data.searchId === data.searchId ? workflow.current.reviews : saved;
                workflow.current = { data: workflow.current?.data.searchId === data.searchId ? workflow.current.data : data, criteria: group.criteria,
                    reviews: retained };
                const next = fieldsFor(group.criteria);
                setForm(next); setSubmitted(JSON.stringify(next)); setResultCriteria({ ...next, year: group.criteria.year ?? 0 });
                setPlan({ input: originalIntent.current?.input ?? criteria.name, criteria: group.criteria, year: group.card.year, source: "ai",
                    requiresReview: false, catalogStatus: "matched", choices: [group.card], notes: [] });
                setSelectedCatalogId(group.card.catalogId); setChoicesOpen(false); setPrintingGroups([]);
                originalIntent.current = { input: originalIntent.current?.input ?? criteria.name, name: group.card.name };
            } },
        }, request.signal, { seed: saved, selected, incoming });
        if (!active()) return;
        workflow.current = { data: workflow.current?.data.searchId === data.searchId ? workflow.current.data : data, criteria: outcome.criteria, reviews: outcome.reviews };
        // Unfinished listing checks are retried once automatically; saved work is reused.
        if (outcome.status === "partial" && !outcome.evaluation?.recommendations.length && !retried)
            return executeWorkflow(workflow.current.data, outcome.criteria, request, current, selected, undefined, true);
        setReviewStates(outcome.reviews); setReviewBusyIds([]); setPrintingGroups(outcome.groups);
        // Deals are complete for the listings that finished; unfinished checks are not shown.
        const found = outcome.status === "partial" && Boolean(outcome.evaluation?.recommendations.length);
        setCompletion(found ? "complete" : outcome.status); setAutoReviewNote(found || outcome.status === "partial" ? "" : outcome.note); setDealEvaluation(outcome.evaluation);
        const fields = fieldsFor(outcome.criteria);
        setResultCriteria({ ...fields, year: outcome.criteria.year ?? 0 });
        if (outcome.status === "needs-selection") requestAnimationFrame(() => printingHeading.current?.focus({ preventScroll: true }));
    }
    async function continueWorkflow(selected?: PrintingGroup) {
        const saved = workflow.current;
        if (!saved || busy || destinationChanged) return;
        controller.current?.abort(); const request = new AbortController(); controller.current = request; const current = ++seq.current;
        setBusy(true); setCompletion(null); setError(""); setAutoReviewNote(""); setSearchStopped(false); setPrintingGroups([]);
        try { await executeWorkflow(saved.data, saved.criteria, request, current, selected); }
        catch (cause) { if (current === seq.current && !request.signal.aborted) setError(cause instanceof Error ? cause.message : "Analysis could not continue."); }
        finally { if (current === seq.current) setBusy(false); }
    }
    function newSearch() {
        controller.current?.abort(); controller.current = null; seq.current++; clearReviews();
        originalIntent.current = null; manualFields.current.clear(); setForm(initial); setPlan(null); setSelectedCatalogId(null);
        setChoicesOpen(true); setDetailsOpen(false); setResult(null); setSubmitted(""); setBusy(false); setCompletion(null);
        setAutoReviewNote(""); setError(""); setSearchStopped(false); setDestinationChanged(false); setElapsed(0);
        setCandidatesOpen(false); setShownCandidates(6); setReviewProgress({ completed: 0, total: 0 });
        requestAnimationFrame(() => { searchField.current?.focus(); searchField.current?.scrollIntoView({ block: "center", behavior: "auto" }); });
    }
    function reviewControls(listing: Listing): ReviewControls {
        return { state: reviewStates[listing.id], loading: reviewBusyIds.includes(listing.id), queued: busy && !excludedReview(reviewStates[listing.id]?.result),
            loadingMode: reviewStates[listing.id]?.result ? "deep" : "initial",
            onStop: cancel,
            onLoadDetails: () => void loadListingDetails(listing), detailsLoading: galleryStates[listing.id]?.loading, detailsError: galleryStates[listing.id]?.error };
    }
    function refineSearch(field: "edition" | "finish") {
        setDetailsOpen(true);
        requestAnimationFrame(() => searchForm.current?.querySelector<HTMLSelectElement>(`[name="card-${field}"]`)?.focus());
    }
    const changed = result && submitted !== JSON.stringify(form);
    const ranked = result ? rankOffers(result, reviewStates, resultCriteria as unknown as CardSearchRequest | null, true, dealEvaluation ?? undefined) : null;
    const freshResults = Boolean(resultCriteria) && !changed && !destinationChanged;
    const recommendations = freshResults && !busy ? ranked?.recommendations ?? [] : [];
    const displayedCompletion = completion;
    const excluded = ranked?.rows.filter(item => excludedReview(reviewStates[item.id]?.result)) ?? [];
    const remaining = ranked?.rows.filter(item => !excludedReview(reviewStates[item.id]?.result) && !recommendations.some(pick => pick.listing.id === item.id)) ?? [];
    const identifiedCount = Object.values(reviewStates).filter(entry => entry.result).length;
    const assessedCount = Object.values(reviewStates).filter(entry => entry.result?.reviewStage === "condition" && entry.result.analysisOutcome === "assessed").length;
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
            <div className={styles.formHeading}><label className={styles.searchLabel} htmlFor="card-name">Which Pokémon card are you looking for?</label>{(form.name || result || plan) && <button type="button" className={styles.textButton} onClick={newSearch}>New search</button>}</div>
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
                {plan.catalogStatus === "ambiguous" && <p>{plan.choices.length ? "Choose a card to start comparing listings." : "Add a set or card number to narrow these results."}</p>}
                {plan.catalogStatus === "ambiguous" && <div className={styles.catalogChoices}>{plan.choices.map(card => <button key={card.catalogId} type="button" onClick={() => chooseCard(card)} aria-pressed={selectedCatalogId === card.catalogId}>
                    <strong>{card.name} · {card.number}</strong><span>{card.set}{card.year ? ` · ${card.year}` : ""}{card.finishes.length ? ` · ${card.finishes.map(finish => finishLabels[finish]).join(" / ")}` : ""}</span>
                </button>)}</div>}
                {plan.notes.length > 0 && <details className={styles.planNotes}><summary>How we identified this card</summary><ul>{plan.notes.map(note => <li key={note}>{note}</li>)}</ul></details>}
            </>}
            {plan.requiresReview && selectedCard && !choicesOpen && !busy && !result && <div className={styles.confirmPlan}>
                <p>Choose a finish above, then find deals.</p>
            </div>}
        </section>}
        {printingGroups.length > 0 && <section className={styles.interpretation} aria-label="Choose a photographed printing">
            <h3 ref={printingHeading} tabIndex={-1}>Which version are you looking for?</h3>
            <p>These versions were identified in the seller photos. Choose one to compare condition and price.</p>
            <div className={styles.catalogChoices}>{printingGroups.map(group => <button type="button" key={group.key} onClick={() => void continueWorkflow(group)}>
                <strong>{group.card.name} · {group.card.number}</strong><span>{group.card.set} · {!group.criteria.finish || group.criteria.finish === "any" ? "Any finish" : finishLabels[group.criteria.finish]} · {group.listingIds.length} {group.listingIds.length === 1 ? "listing" : "listings"}</span>
            </button>)}</div>
        </section>}
        <div ref={statusPanel} data-state={busy ? "running" : displayedCompletion ?? undefined} className={busy ? styles.progressPanel : styles.completionPanel} role="status" aria-live="polite" aria-atomic="true">
            {busy ? <><span className={styles.spinner} aria-hidden="true" /><div><strong>{phase === "understanding" ? "Finding your card" : phase === "searching" ? "Searching current eBay listings" : phase === "refreshing" ? "Confirming current prices" : phase === "comparing" ? "Choosing the best deals for the money" : phase === "assessing" ? `Assessing condition · ${reviewProgress.completed} of ${reviewProgress.total}` : `Confirming cards · ${reviewProgress.completed} of ${reviewProgress.total}`}</strong>
                <p>{phase === "understanding" ? "Reading your description and checking the catalog." : phase === "searching" ? "Loading current listings from eBay." : phase === "refreshing" ? "Checking the latest price, availability and delivery." : phase === "reviewing" || phase === "assessing" ? `${result?.searched ?? 0} listings found · ${identifiedCount} identification checks · ${assessedCount} condition reviews` : "Comparing assessed quality and delivered price to choose your deals."} <span aria-hidden="true">{elapsed}s elapsed</span></p></div><button type="button" className={styles.textButton} onClick={cancel}>Stop search</button></>
                : result && displayedCompletion && freshResults ? <><span aria-hidden="true">{displayedCompletion === "complete" ? "✓" : "!"}</span><div><strong>{displayedCompletion === "complete" ? "Deal comparison complete" : displayedCompletion === "needs-selection" ? "Choose a version to continue" : displayedCompletion === "partial" ? "Some listings still need checking" : displayedCompletion === "no-listings" ? "No listings found" : "No recommendation from this search"}</strong><p>{result.searched} listings scanned · {result.detailChecks} detail checks · {Object.values(reviewStates).filter(entry => entry.result?.photos.length).length} listings photo-checked</p></div></> : null}
        </div>
        {!busy && freshResults && (completion === "partial" && !dealEvaluation || searchStopped) && workflow.current && <button type="button" className={`${styles.textButton} ${styles.nextStep}`} onClick={() => void continueWorkflow()}>Finish checking <span aria-hidden="true">→</span></button>}
        {searchStopped && <p className={styles.notice} role="status">Search stopped. Completed analysis is retained; continue or start a new search.</p>}
        {error && <div className={styles.error} role="alert"><strong>Search update</strong><p>{error}</p>{!busy && <button type="button" className={`${styles.textButton} ${styles.nextStep}`} onClick={() => void search()}>Try search again</button>}</div>}
        {result && <section className={styles.results} aria-label="Search results">
            <div className={styles.resultsHeader}><div><p className={styles.eyebrow}>YOUR RESULTS</p><h2 ref={resultsHeading} tabIndex={-1}>{busy ? "Comparing current listings" : !freshResults ? "Previous search results" : ranked?.recommendations.length ? "Your best deals" : remaining.length ? "Listings found" : "No matching listing in this search"}</h2><p>{result.query}</p></div><p className={styles.timestamp}>Checked {time(result.checkedAt)}<br />{result.searched} listings scanned · {result.detailChecks} detail checks</p></div>
            {(changed || destinationChanged || !resultCriteria) && <p className={styles.notice} role="status">{destinationChanged ? "Shipping destination changed." : "Your search details have changed."} Search again for updated results.</p>}
            {result.priceRange && <p className={styles.appliedBudget}>Price range: {priceRangeLabel(result.priceRange)} total · before tax</p>}
            <p className={styles.resultNotice}>{!freshResults ? "These results belong to the previous search. Search again to compare your updated selection." : ranked?.recommendations.length ? "Compare the total price and photo-assessed condition. Recommended listings have a current price check." : busy ? "Listings appear as the search continues. Your reviewed shortlist will follow." : remaining.length ? "Open a listing to see its seller photos and completed analysis." : "No listing met the selected card and price requirements in the checked results."}</p>
            {autoReviewNote && <p className={styles.autoReviewNote}>{autoReviewNote}</p>}
            {/* Retrieval interruptions are logged on the server; listings that loaded are compared normally. */}
            <details className={styles.searchCoverage}><summary>What was checked</summary><p>{result.notice}</p><p>Eligible listings receive photo identification, followed by progressive condition analysis. Recommendations require a complete condition review and current delivery price. The full seller gallery remains available. This shortlist compares the listings checked in your search.</p>{dealEvaluation?.notice && <p>{dealEvaluation.notice}</p>}</details>
            {!ranked?.recommendations.length && result.mode !== "discovery" && form.finish === "any" && <button type="button" className={`${styles.textButton} ${styles.nextStep}`} onClick={() => { setDetailsOpen(true); requestAnimationFrame(() => document.querySelector<HTMLSelectElement>('[name="card-finish"]')?.focus()); }}>Choose a finish to narrow the comparison ↑</button>}
            <div className={styles.otherListings}>{recommendations.map(({ listing, label }) => <ListingCard key={listing.id} listing={listing} recommendation={label} whyThisPick={dealEvaluation?.recommendations.find(pick => pick.listingId === listing.id)?.reason} review={reviewControls(listing)} onRefineSearch={refineSearch} onAsk={(question, history) => askAboutListing(listing, question, history)} chatDisabled={!freshResults || busy || reviewBusyIds.includes(listing.id) || !reviewStates[listing.id]?.result || listing.sourceFingerprint !== reviewStates[listing.id]?.result?.sourceFingerprint} />)}</div>
            {freshResults && recommendations.length > 0 && !!dealEvaluation?.marketComparisons.length && <details className={styles.searchCoverage}>
                <summary>Recent sales for this printing</summary>
                <p>Certified PSA and CGC copies are separate comparisons. A photo estimate does not make an ungraded copy a certified card.</p>
                {dealEvaluation.marketComparisons.map(comparison => <section key={JSON.stringify([comparison.identity, comparison.grader, comparison.grade])} aria-label={`${comparison.label}, ${comparison.identity.set}, ${comparison.identity.edition}`}>
                    <h3>{comparison.label} · {money(comparison.median)} median</h3>
                    <p>{comparison.identity.name} · {comparison.identity.set} · {comparison.identity.number} · {{ unlimited: "Unlimited", "first-edition": "1st Edition", shadowless: "Shadowless" }[comparison.identity.edition]} · {{ holo: "Holo", "non-holo": "Non-holo", "reverse-holo": "Reverse holo" }[comparison.identity.finish]}</p>
                    <p>{comparison.sampleSize} recorded sales · last {comparison.periodDays} days · checked {time(comparison.checkedAt)}</p>
                    <p>{comparison.note}</p>
                    <ul>{comparison.sales.slice(0, 3).map(sale => <li key={sale.id}><a href={sale.url} target="_blank" rel="noopener noreferrer">{money(sale.price)} · {new Date(sale.soldAt).toLocaleDateString()} · {sale.title}</a></li>)}</ul>
                </section>)}
            </details>}
            {remaining.length > 0 && <div className={styles.candidates}><button type="button" className={styles.candidateToggle} aria-expanded={candidatesOpen} aria-controls="candidate-listings" onClick={() => setCandidatesOpen(!candidatesOpen)}><span>{remaining.length} {recommendations.length ? "other matching listings" : "listings under consideration"}</span><span aria-hidden="true">{candidatesOpen ? "−" : "+"}</span></button>{candidatesOpen && <div id="candidate-listings" className={styles.otherListings}>{remaining.slice(0, shownCandidates).map(item => <ListingCard key={item.id} listing={item} discovery={result.mode === "discovery"} recommendation={null} review={reviewControls(item)} onRefineSearch={refineSearch} onAsk={(question, history) => askAboutListing(item, question, history)} chatDisabled={!freshResults || busy || reviewBusyIds.includes(item.id) || !reviewStates[item.id]?.result || item.sourceFingerprint !== reviewStates[item.id]?.result?.sourceFingerprint} chatDisabledReason="Chat becomes available after automatic photo identification." />)}</div>}</div>}
            {excluded.length > 0 && <details className={styles.searchCoverage}><summary>{excluded.length} listings excluded from this search</summary><p>These listings did not meet the selected card, card type, condition, seller or purchase requirements.</p><ul>{excluded.map(item => <li key={item.id}><a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a></li>)}</ul></details>}
            {!recommendations.length && !remaining.length && <div className={styles.noResults}><SearchIcon /><p>{result.priceRange ? "Try widening the price range or changing the condition to see more listings." : "Check the selected printing and condition, or search a shorter card name."}</p><button type="button" className={styles.textButton} onClick={() => searchField.current?.focus()}>Edit search ↑</button></div>}
            {candidatesOpen && remaining.length > shownCandidates && <button type="button" className={styles.textButton} onClick={() => setShownCandidates(value => value + 6)}>Show more listings ({shownCandidates} of {remaining.length} shown)</button>}
            <p className={styles.resultsFoot}>Prices are snapshots and may change. Confirm the photos, condition, shipping and tax on eBay before buying.{result.shippingDestination ? ` Shipping quoted for ${result.shippingDestination}.` : " Add a ZIP code for destination-specific shipping."}</p>
        </section>}
        {!result && !busy && !plan && <div className={styles.starters}><div className={styles.starterHeading}><h3>Start with a favorite</h3><span>Or search for any card above</span></div><div className={styles.exampleGrid}>{examples.map((example, index) => <button type="button" key={example.name} className={styles.example} onClick={() => { clearReviews(); setPlan(null); originalIntent.current = null; manualFields.current = new Set([...manualFields.current].filter(field => field === "minPrice" || field === "maxPrice")); setForm(previous => ({ ...initial, name: example.name, number: example.number, set: example.set, finish: example.finish, minPrice: previous.minPrice, maxPrice: previous.maxPrice })); setDetailsOpen(true); searchField.current?.focus(); }}><span className={`${styles.cardMark} ${styles[`mark${index}`]}`} aria-hidden="true">{index === 0 ? "ϟ" : index === 1 ? "✦" : "☾"}</span><span><strong>{example.label}</strong><small>{example.subtitle}</small></span><span className={styles.exampleArrow} aria-hidden="true">↗</span></button>)}</div></div>}
        <footer className={styles.method}><div><span className={styles.methodNumber}>01</span><p><strong>Match the card</strong><span>Set, number, condition and printing.</span></p></div><div><span className={styles.methodNumber}>02</span><p><strong>Count the full cost</strong><span>Item + quoted shipping, before tax.</span></p></div><div><span className={styles.methodNumber}>03</span><p><strong>Check the actual listing</strong><span>Seller details and a fresh price check.</span></p></div></footer>
        <details className={styles.searchCoverage}><summary>About condition estimates</summary><p>Condition and estimated grades describe what is visible in seller photos. They are not professional grades or authentication, and hidden wear can affect the actual condition. Certified slab grades are shown separately. Recommended copies receive automatic identity and condition checks before the final deal comparison.</p></details>
        <p className={styles.footnote}>Independent collector’s tool. Not affiliated with Pokémon or eBay. No purchases or bids are placed here.</p>
    </section>;
}
