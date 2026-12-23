import { valueConditionForFilter } from "../../../shared/photo-grade.ts";
import { rawConditionFilters, type RawConditionFilter } from "../../../shared/card-search.ts";
import { catalogPhotosForEdition, isLibraryImage, isOneEditionSet, isVerifiedCatalogPhoto, referenceEdition } from "../../../shared/catalog-photo.ts";
import { StockPhoto, useStockPhoto } from "./StockPhoto.tsx";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { fetchSearchCost, fetchShippingDestination } from "../api";
import { SHIPPING_DESTINATION_REVISION, SHIPPING_DESTINATION_SAVED } from "./ShippingDestination";
import { ZipPrompt } from "./ZipPrompt";
import styles from "./CardSearch.module.css";
import { closeKeyboard } from "../keyboard.ts";
import { useBack } from "../back.ts";
import { FavoriteCards } from "./FavoriteCards";
import type { Favorite } from "../favorites.ts";
import { orbitHandlers, useSearchOrbit } from "../orbit.ts";
import orbitStyles from "./Orbit.module.css";
import { foilTilt } from "../foil.ts";
import { SearchProgress } from "./SearchProgress";
import { startCheck, type CheckedPhoto, type RailListing } from "../search-progress-view";
import { PriceRail } from "./PriceRail";
import { SearchButton } from "./SearchButton";
import { StatusIcon } from "./StatusIcon";
import { LiveRanking } from "./LiveRanking";
import { SlabLabel } from "./SlabLabel";
import { Drawer } from "./Drawer";
import { AnyCardValue } from "./CardValue";
import { CardValueLookup } from "./ScanValue";
import { SearchListingCard as ListingCard, type ReviewState, type ReviewControls } from "./SearchListingCard";
import { explainPicks, type PickExplanation } from "../pick-explanation.ts";
import { listingChatReady, selectedReference, interpretationText, photoCheckNote, cardTitle, splitTitle } from "../search-workflow";
import { applyListingSnapshot, excludedReview, rankOffers, type PrintingGroup, type ReviewEntry, type WorkflowStatus } from "../../../shared/search-pipeline.ts";
import { usesGradedQueue } from "../../../shared/graded-queue.ts";
import { pendingSearch, rememberSearch, SearchInterrupted, stopSearchRun, streamSearchRun, type SearchRunHandlers } from "../search-run.ts";
import { labelGrades, typedSlab, type CardSearchRequest, type CardSearchResponse, type SearchListing } from "../../../shared/card-search.ts";
import type { SearchPlan, CatalogChoice } from "../../../shared/search-plan.ts";
import { validShippingZip } from "../../../shared/shipping-zip.ts";
import type { ListingReviewMode } from "../../../shared/listing-review.ts";
import type { DealEvaluation } from "../../../shared/deals.ts";
import type { ListingChatMessage, ListingChatResponse } from "../../../shared/listing-chat.ts";
import { stopPendingListingRequests, type GalleryLoadStates } from "../listing-request-cancellation.ts";
import { AuctionResults } from "./auctions/AuctionResults";
import { ListingTypeSwitch, type ListingType } from "./auctions/ListingTypeSwitch";
import { useAuctionRun } from "./auctions/useAuctionRun.ts";
import type { AuctionWindow } from "../../../shared/auctions/types.ts";

type SearchInput = { name: string; number: string; set: string; finish: string; condition: string; grader: string; grade: string; edition: string; minPrice: string; maxPrice: string };
type Listing = SearchListing;
type SearchResult = CardSearchResponse;
const conditionNames: Record<RawConditionFilter, string> = {
    any: "Any condition", "exclude-damaged": "Exclude damaged", mint: "Mint", "near-mint": "Near mint",
    "mint-or-near-mint": "Mint or near mint", "lightly-played": "Lightly played",
    "moderately-played": "Moderately played", "heavily-played": "Heavily played", damaged: "Damaged",
};
const initial: SearchInput = { name: "", number: "", set: "", finish: "any", condition: "any", grader: "raw", grade: "9", edition: "any", minPrice: "", maxPrice: "" };
function fieldsFor(criteria: CardSearchRequest): SearchInput {
    return { ...initial, ...criteria, number: criteria.number ?? "", set: criteria.set ?? "", grade: criteria.grade || initial.grade,
        minPrice: criteria.minPrice == null ? "" : String(criteria.minPrice), maxPrice: criteria.maxPrice == null ? "" : String(criteria.maxPrice) } as SearchInput;
}
/** The meter after a search: what its AI work cost, in cents below a dollar. */
const searchCostText = (usd: number) => usd < 1 ? `${(usd * 100).toFixed(1)}¢` : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(usd);
const money = (value: number | null) => value === null ? "Not quoted" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
const finishLabels = { holo: "Holo", "reverse-holo": "Reverse holo", "non-holo": "Non-holo" };
const editionLabels: Record<string, string> = { any: "Any edition", unlimited: "Unlimited", "first-edition": "1st Edition", shadowless: "Shadowless" };
const titleFor = (card: { name: string; set: string; number: string }, { edition, finish }: SearchInput, year: number | null | undefined) =>
    cardTitle(card, year, edition !== "any" && (editionLabels[edition] ?? edition), finish !== "any" && (finishLabels[finish as keyof typeof finishLabels] ?? finish));
const time = (value: string) => new Date(value).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const priceRangeLabel = (range: NonNullable<SearchResult["priceRange"]>) => range.minPrice === null ? `Up to ${money(range.maxPrice)}`
    : range.maxPrice === null ? `${money(range.minPrice)} and up` : `${money(range.minPrice)}–${money(range.maxPrice)}`;
function SearchIcon() { return <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" /></svg>; }
/** Catalog reference photos are restricted to catalog hosts and the individually verified reference scan. */
function catalogPhoto(value: string | undefined): string | null {
    if (value && (isVerifiedCatalogPhoto(value) || isLibraryImage(value))) return value;
    try {
        const url = new URL(value ?? "");
        return url.protocol === "https:" && ["images.pkmnprices.com", "assets.tcgdex.net"].includes(url.hostname) && !url.username && !url.password && !url.port && !url.search && !url.hash ? url.href : null;
    } catch { return null; }
}
function catalogArtwork(card: CatalogChoice, edition: string, finish: string) {
    const sources = catalogPhotosForEdition(card, edition, finish).map(catalogPhoto).filter((url): url is string => Boolean(url))
        .flatMap(url => url.startsWith("https://assets.tcgdex.net/") && url.endsWith("/low.webp")
            ? [url.replace("/low.webp", "/high.webp"), url] : [url]);
    const printing = { catalogId: card.catalogId, name: card.name, set: card.set, number: card.number || null,
        edition: referenceEdition(card.set, edition, card.edition) ?? null,
        finish: finish === "any" ? (card.finishes.length === 1 ? card.finishes[0]! : null) : finish };
    return { printing, sources };
}
function CatalogArtwork({ card, edition, finish, pulled = false }: { card: CatalogChoice; edition: string; finish: string; pulled?: boolean }) {
    const { printing, sources } = catalogArtwork(card, edition, finish);
    const { src: image, onError } = useStockPhoto(printing, "find", sources);
    return <figure className={`${styles.referenceArtwork} ${pulled ? styles.pulled : ""}`}>
        {pulled && <span className={styles.sparks} aria-hidden="true">{Array.from({ length: 12 }, (_, index) => <i key={index} style={{ "--k": index } as CSSProperties} />)}</span>}
        <div>{image ? <img key={image} src={image} width="245" height="337" alt={`${card.name}, ${card.set} ${card.number} — catalog reference`} decoding="async" referrerPolicy="no-referrer" onError={onError} />
            : <span className={styles.cardTile} aria-label={`${card.name}, ${card.set} ${card.number}`}><strong>{card.name}</strong><small>{card.set}</small><small className={styles.number}>{card.number}</small></span>}</div>
        {image && <figcaption>{isLibraryImage(image)
            ? <span className={styles.checkedScan}><span aria-hidden="true">✓</span> Verified scan</span>
            : "Catalog photo. Edition may vary."}</figcaption>}
    </figure>;
}

/** Sign-in hooks for the search. Without them the search works as it always has. */
export interface SearchGate {
    /** Signed out: Find deals asks to sign in instead of searching. */
    signedOut: boolean;
    onSignInNeeded: (query: string) => void;
    /** Called once a search has been sent, so the balance can refresh. */
    onSearchSent: () => void;
    /** Owners and admins also see what each search cost; buyers never do. */
    admin?: boolean;
    /** A search to run once, after coming back from sign-in. */
    resumeQuery: string | null;
    /** The quiet balance line under the search button. */
    hint: string | null;
}

export function CardSearch({ onShippingSettings, gate, startQuery }: { onShippingSettings: () => void; gate?: SearchGate; /** A search another page asked for (Movers' "Find a copy to buy"): filled in and run once. */ startQuery?: string }) {
    const [form, setForm] = useState(initial);
    type OptionKey = "card" | "condition" | "price" | "printing" | "finish" | "edition";
    const [openOption, setOpenOption] = useState<OptionKey | null>(null);
    // The option chips light up once, left to right, when the page opens.
    const lastOption = useRef<OptionKey>("card");
    if (openOption) lastOption.current = openOption;
    const shownOption = openOption ?? lastOption.current;
    const closeOption = () => {
        searchForm.current?.querySelector<HTMLButtonElement>('[aria-controls="search-option-panel"][aria-expanded="true"]')?.focus();
        setOpenOption(null);
    };
    const focusOption = (key: OptionKey) => { setOpenOption(key); requestAnimationFrame(() => searchForm.current?.querySelector<HTMLElement>(`[data-option="${key}"] [aria-pressed="true"], [data-option="${key}"] input`)?.focus()); };
    const [busy, setBusy] = useState(false);
    const [phase, setPhase] = useState<"understanding" | "searching" | "reviewing" | "refreshing" | "assessing" | "comparing">("searching");
    const [choicesOpen, setChoicesOpen] = useState(true);
    // Set when the user picks another printing from "Not this card?", so the swap gets its flip.
    const [pulledCard, setPulledCard] = useState<string | null>(null);
    const [selectedCatalogId, setSelectedCatalogId] = useState<string | null>(null);
    // Buy now (Find's search) or Auctions ending soon (server/auctions). The ref lets a click switch and search at once.
    const [listingType, setListingType] = useState<ListingType>("buy-now");
    const listingTypeNow = useRef<ListingType>("buy-now");
    const auctions = useAuctionRun();
    // Outlives an edit, which clears the auctions themselves.
    const auctionWindow = useRef<AuctionWindow>(10);
    const showAuctionWindow = (windowHours: AuctionWindow) => { auctionWindow.current = windowHours; void auctions.start({ ...auctions.state.request!, windowHours, preparationId: undefined }); };
    const [valueOpen, setValueOpen] = useState(false);
    const [favoriteValue, setFavoriteValue] = useState<Favorite | null>(null);
    // Listings queued for confirming, and the latest seller photos being checked, for the searching panel.
    const [plannedChecks, setPlannedChecks] = useState(0);
    const [checkedPhotos, setCheckedPhotos] = useState<CheckedPhoto[]>([]);
    const [completion, setCompletion] = useState<WorkflowStatus | null>(null);
    const [canContinue, setCanContinue] = useState(true);
    const [searchBuild, setSearchBuild] = useState<string>();
    const [searchCost, setSearchCost] = useState<{ costUsd: number; ebayCalls: number | null } | null>(null);
    const [revealId, setRevealId] = useState<string | null>(null);
    const wasBusy = useRef(false);
    const [autoReviewNote, setAutoReviewNote] = useState("");
    const statusPanel = useRef<HTMLDivElement>(null);
    const [plan, setPlan] = useState<SearchPlan | null>(null);
    // The grade typed in the search text, shown only while the AI is still reading it.
    const [typedGrade, setTypedGrade] = useState<ReturnType<typeof typedSlab>>(null);
    const [limitNote, setLimitNote] = useState("");
    const [result, setResult] = useState<SearchResult | null>(null);
    const [error, setError] = useState("");
    const [interruptedId, setInterruptedId] = useState<string | null>(null);
    const [resumeId, setResumeId] = useState(pendingSearch);
    const [searchStopped, setSearchStopped] = useState(false);
    const [zip, setZip] = useState<string | null>(null);
    const [shippingError, setShippingError] = useState(false);
    // Searching with no ZIP asks for one first ("search"); the pin chip opens the same prompt to change it ("edit").
    const [zipPrompt, setZipPrompt] = useState<false | "search" | "edit">(false);
    const skippedZip = useRef(false);
    const [destinationChanged, setDestinationChanged] = useState(false);
    const [submitted, setSubmitted] = useState("");
    const [candidatesOpen, setCandidatesOpen] = useState(false);
    const [shownCandidates, setShownCandidates] = useState(6);
    const [reviewStates, setReviewStates] = useState<Record<string, ReviewState & ReviewEntry>>({});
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
    const searchField = useRef<HTMLTextAreaElement>(null);
    const searchForm = useRef<HTMLFormElement>(null);
    const optionPanel = useRef<HTMLDivElement>(null);
    useBack(openOption !== null, closeOption, optionPanel);
    useEffect(() => {
        if (!openOption || !window.matchMedia("(max-width: 40rem)").matches) return;
        // Reveal only as much as needed. A touch should not focus a price
        // or printing field and summon the keyboard before it is chosen.
        optionPanel.current?.scrollIntoView({ block: "nearest",
            behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    }, [openOption]);
    const searchBar = useRef<HTMLDivElement>(null);
    const maxPriceField = useRef<HTMLInputElement>(null);
    const resultsHeading = useRef<HTMLHeadingElement>(null);
    const knownZip = useRef<string | null | undefined>(undefined);
    const seq = useRef(0);
    const [completedRunToFocus, setCompletedRunToFocus] = useState<number | null>(null);
    useLayoutEffect(() => {
        if (completedRunToFocus === seq.current) resultsHeading.current?.focus({ preventScroll: true });
    }, [completedRunToFocus]);
    const manualFields = useRef(new Set<keyof SearchInput>());
    // A previously selected filter is a default when the buyer types a new description.
    const changedAfterText = useRef(new Set<keyof SearchInput>());
    const originalIntent = useRef<{ input: string; name: string } | null>(null);
    // What the box says for the current fields: the words that were searched, or a reattached card's year.
    const [boxWords, setBoxWords] = useState<{ name: string; set: string; number: string } & ({ text: string } | { year: number | undefined }) | null>(null);
    const titleParts = useRef({ set: "", number: "" });
    const planHeading = useRef<HTMLHeadingElement>(null);
    const printingHeading = useRef<HTMLHeadingElement>(null);
    const choosingPrinting = printingGroups.length > 0;
    useEffect(() => {
        if (!choosingPrinting || !printingHeading.current) return;
        // Only one next step. Keep the first choice in reach without moving
        // the buttons under a finger while a long picker is coming into view.
        printingHeading.current.focus({ preventScroll: true });
        printingHeading.current.closest("section")?.scrollIntoView({ block: "start", behavior: "instant" });
    }, [choosingPrinting]);
    const budgetError = form.minPrice !== "" && form.maxPrice !== "" && Number(form.minPrice) > Number(form.maxPrice)
        ? "Maximum price must be at least the minimum price." : "";
    useEffect(() => () => { chatRequests.current.forEach(request => request.abort()); }, []);
    // Coming back from sign-in: fill in the search the visitor typed and run it once.
    const resumed = useRef(false);
    useEffect(() => {
        const query = startQuery || gate?.resumeQuery;
        if (!query || gate?.signedOut || resumed.current) return;
        resumed.current = true;
        setForm(previous => ({ ...previous, name: query }));
        requestAnimationFrame(() => searchForm.current?.requestSubmit());
    }, [startQuery, gate?.resumeQuery, gate?.signedOut]);
    useEffect(() => {
        let active = true;
        let shippingSequence = 0;
        const shipping = new AbortController();
        // A signed-out visitor has no delivery settings to read yet.
        if (gate?.signedOut) return () => { active = false; shipping.abort(); };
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
    // An identified card shows its whole title. Until then the box keeps the words that were searched.
    const selectedCard = selectedReference(plan, selectedCatalogId, form);
    const boxText = selectedCard ? titleFor(selectedCard, form, selectedCard.year)
        : boxWords && boxWords.name === form.name && boxWords.set === form.set && boxWords.number === form.number
            ? "text" in boxWords ? boxWords.text : titleFor(form, form, boxWords.year) : form.name;
    // The box grows to fit a long title. Browsers without field-sizing get the height set here.
    useLayoutEffect(() => {
        const box = searchField.current;
        if (!box || CSS.supports("field-sizing", "content")) return;
        const fit = () => { box.style.height = "auto"; box.style.height = `${box.scrollHeight}px`; };
        fit();
        window.addEventListener("resize", fit);
        return () => window.removeEventListener("resize", fit);
    }, [boxText]);
    function clearReviews() {
        // Auctions found for the last card, filters or ZIP never stay under changed ones.
        auctions.reset();
        setSearchCost(null); setSearchBuild(undefined);
        rememberSearch(null); setResumeId(null);
        chatRequests.current.forEach(request => request.abort()); chatRequests.current.clear(); setDealEvaluation(null);
        setReviewBusyIds([]); setReviewStates({}); setResultCriteria(null); workflow.current = null; setPrintingGroups([]);
        galleryRequests.current.forEach(request => request.abort()); galleryRequests.current.clear(); setGalleryStates({});
    }
    function update(key: keyof SearchInput, value: string) {
        clearReviews();
        if (key === "name") {
            originalIntent.current = null;
            changedAfterText.current.clear();
            // The first edit of a shown title starts from the card it names.
            if (boxText !== form.name) titleParts.current = selectedCard ?? form;
            setBoxWords(null);
        } else changedAfterText.current.add(key);
        if (busy) { controller.current?.abort(); seq.current++; setBusy(false); }
        manualFields.current.add(key);
        if (["name", "number", "set"].includes(key)) { setPlan(null); setSelectedCatalogId(null); setChoicesOpen(true); }
        const kept = splitTitle(value, titleParts.current);
        setForm(previous => {
            const next = { ...previous, [key]: value };
            // A new name also replaces an unsubmitted favorite's automatic printing.
            if (key === "name") for (const field of ["number", "set", "finish", "edition", "grader", "grade", "condition"] as const) {
                if (!manualFields.current.has(field)) next[field] = field === "set" || field === "number" ? kept[field] : initial[field];
            }
            return next;
        });
    }
    function chooseFavorite({ name, number, set, finish }: Favorite) {
        clearReviews();
        setPlan(null);
        setSelectedCatalogId(null);
        setOpenOption(null);
        setError("");
        setBoxWords(null); titleParts.current = { set: "", number: "" };
        originalIntent.current = null;
        changedAfterText.current.clear();
        const keepLabel = form.grader !== "raw" && (manualFields.current.has("grader") || manualFields.current.has("grade"));
        const keepCondition = form.grader === "raw" && manualFields.current.has("condition");
        manualFields.current = new Set([...manualFields.current].filter(field => field === "minPrice" || field === "maxPrice" ||
            keepCondition && field === "condition" ||
            keepLabel && (field === "grader" || field === "grade")));
        setForm(({ minPrice, maxPrice, grader, grade, condition }) => ({ ...initial, name, number, set, finish, minPrice, maxPrice,
            ...(keepCondition && { condition }), ...(keepLabel && { grader, grade }) }));
        searchField.current?.focus();
    }
    function chooseCard(card: CatalogChoice) {
        if (!plan) return;
        const keepFinish = manualFields.current.has("finish") || (plan.requiresReview && form.finish !== "any");
        const next = { ...form, name: card.name, set: card.set, number: card.number,
            edition: form.edition === "any" && card.edition ? card.edition : form.edition,
            finish: keepFinish ? form.finish : card.finishes.length === 1 ? card.finishes[0]! : "any" };
        const needsFinish = next.finish === "any" && card.finishes.length !== 1 && !manualFields.current.has("finish");
        const selectedPlan: SearchPlan = { ...plan, requiresReview: needsFinish,
            criteria: { ...plan.criteria, name: next.name, set: next.set, number: next.number, finish: next.finish as CardSearchRequest["finish"], edition: next.edition as CardSearchRequest["edition"] } };
        originalIntent.current = { input: plan.input, name: next.name };
        clearReviews(); setPlan(selectedPlan); setForm(next); setChoicesOpen(false); setSelectedCatalogId(card.catalogId); if (needsFinish) setOpenOption("finish");
        if (needsFinish) {
            if (busy) { controller.current?.abort(); seq.current++; setBusy(false); }
            focusOption("finish");
        } else void search(undefined, { fields: next, plan: selectedPlan, catalogId: card.catalogId });
    }
    async function search(event?: FormEvent, selection?: { fields: SearchInput; plan: SearchPlan; catalogId?: string }) {
        event?.preventDefault();
        const input = selection?.fields ?? form;
        if (!input.name.trim() || busy && !selection) return;
        const shownWords = boxText.trim();
        if (budgetError) { focusOption("price"); return; }
        if (searchForm.current && !searchForm.current.reportValidity()) return;
        if (gate?.signedOut) { gate.onSignInNeeded(input.name.trim()); return; }
        if (!selection && knownZip.current === null && !shippingError && !skippedZip.current) { setZipPrompt("search"); return; }
        clearReviews(); setCompletion(null); setCanContinue(true); setPlannedChecks(0); setCheckedPhotos([]); setAutoReviewNote("");
        if (selectedCatalogId || plan?.choices.length === 1) setChoicesOpen(false);
        controller.current?.abort();
        const request = new AbortController(); controller.current = request;
        const current = ++seq.current;
        closeKeyboard();
        setBusy(true); setError(""); setLimitNote(""); setSearchStopped(false); setResult(null); setDestinationChanged(false); setCandidatesOpen(false); setShownCandidates(6);
        let body = { ...input, year: selection?.plan.year ?? 0, name: input.name.trim(), number: input.number.trim(), set: input.set.trim() };
        let preparationId = selection?.plan.preparationId;
        let catalogId = selection ? selection.catalogId ?? selectedCatalogId : null;
        setSubmitted(JSON.stringify(input));
        requestAnimationFrame(() => statusPanel.current?.scrollIntoView({ block: "nearest", behavior: "auto" }));
        try {
            // Every submitted search is interpreted by AI, including repeated
            // names and manually completed fields. A catalog selection only
            // continues the already-interpreted search that opened its picker.
            if (!selection) {
                setPhase("understanding");
                setTypedGrade(body.grader === "raw" && !manualFields.current.has("grader") && !changedAfterText.current.has("grader") ? typedSlab(body.name) : null);
                const defaults: Partial<SearchInput> = {}, overrides: Partial<SearchInput> = {};
                for (const key of Object.keys(initial) as (keyof SearchInput)[]) {
                    if (key === "name" || key === "grade" && body.grader === "raw") continue;
                    if (changedAfterText.current.has(key)) overrides[key] = body[key];
                    else if (manualFields.current.has(key) || key === "grade" || body[key] !== initial[key]) defaults[key] = body[key];
                }
                const understood = await fetch("/api/card-search/interpret", { method: "POST", headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" },
                    body: JSON.stringify({ input: originalIntent.current ? interpretationText(originalIntent.current, body.name) : splitTitle(body.name, titleParts.current).rest, defaults, overrides }), signal: request.signal });
                const prepared: SearchPlan & { error?: string } = await understood.json();
                if (understood.status === 402 && current === seq.current && !request.signal.aborted) {
                    setLimitNote(prepared.error || "No searches are available right now.");
                    return;
                }
                if (!understood.ok) throw new Error(prepared.error || "Could not understand this card description. Your search details are preserved; try again.");
                if (current !== seq.current || request.signal.aborted) return;
                preparationId = prepared.preparationId;
                originalIntent.current = { input: prepared.input, name: prepared.criteria.name };
                const next = fieldsFor(prepared.criteria);
                setForm(next); setSubmitted(JSON.stringify(next)); setTypedGrade(null);
                setBoxWords({ text: shownWords, name: next.name, set: next.set, number: next.number });
                let keptPick = false;
                if (prepared.catalogStatus !== "skipped" || prepared.requiresReview) {
                    setPlan(prepared);
                    // A card already picked stays picked through a retry, unless a filter now rules it out.
                    const card = prepared.catalogStatus === "matched" && prepared.choices.length === 1 ? prepared.choices[0]
                        : prepared.choices.find(choice => choice.catalogId === selectedCatalogId &&
                            (next.edition === "any" || !choice.edition || choice.edition === next.edition) &&
                            (next.finish === "any" || !choice.finishes.length || choice.finishes.some(finish => finish === next.finish)));
                    keptPick = Boolean(card) && prepared.choices.length > 1 && (next.finish !== "any" || manualFields.current.has("finish"));
                    setChoicesOpen(prepared.requiresReview && !card);
                    setSelectedCatalogId(card?.catalogId ?? null);
                    catalogId = card?.catalogId ?? null;
                }
                if (prepared.requiresReview && !keptPick) {
                    setOpenOption(null);
                    requestAnimationFrame(() => { planHeading.current?.focus({ preventScroll: true }); planHeading.current?.closest("section")?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" }); });
                    return;
                }
                setOpenOption(null);
                body = { ...next, year: prepared.year ?? 0 };
            }
            setPhase("searching");
            // Switching printings after retrieval starts needs a new search, not a replay of this permit.
            if (preparationId) setPlan(previous => previous && { ...previous, preparationId: undefined });
            if (listingTypeNow.current === "auction") {
                setResultCriteria({ ...body });
                void auctions.start({ criteria: body as unknown as CardSearchRequest, catalogId, preparationId, windowHours: auctionWindow.current })
                    .finally(() => gate?.onSearchSent());
                return;
            }
            const started = await executeRun("run", { ...body, preparationId }, body as unknown as CardSearchRequest, request, current,
                () => { setResultCriteria({ ...body }); setCandidatesOpen(false); }, () => gate?.onSearchSent());
            // Out of searches for today is a calm note, not an error.
            if (started.kind === "refused") { if (current === seq.current) setLimitNote(started.message); return; }
            // Move focus when the completed results render. A later frame can
            // otherwise take focus back after the user starts editing again.
            if (current === seq.current) setCompletedRunToFocus(current);
        } catch (cause) {
            if (current === seq.current && !request.signal.aborted) setError(cause instanceof Error ? cause.message : "Could not reach the app. Try again.");
        } finally { if (current === seq.current) setBusy(false); }
    }
    function cancel() {
        stopSearchRun(workflow.current?.data.searchId);
        controller.current?.abort(); seq.current++;
        stopPendingListingRequests(galleryRequests.current, chatRequests.current, setGalleryStates);
        setBusy(false); setReviewBusyIds([]); setError(""); setCompletion(null); setSearchStopped(true);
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
    /** Follow one server search run and draw its events. The server reviews,
     * prices and ranks; this only updates what the page shows. */
    async function executeRun(route: "run" | "run/continue", body: object, initialCriteria: CardSearchRequest, request: AbortController, current: number,
        onFirstBatch?: (data: SearchResult, criteria: CardSearchRequest) => void, onResponse?: () => void) {
        const active = () => current === seq.current && !request.signal.aborted;
        let criteria = initialCriteria, first = true;
        const handlers: SearchRunHandlers = {
            preview: evaluation => { if (active()) setDealEvaluation(evaluation); },
            batch: (batch, batchCriteria) => { if (active()) {
                criteria = batchCriteria;
                const same = workflow.current?.data.searchId === batch.searchId;
                const retained = same ? workflow.current!.reviews : {};
                let merged = batch;
                // Graded quote events already include every snapshot received so far.
                if (!usesGradedQueue(criteria)) for (const entry of Object.values(retained))
                    if (entry.result?.listingSnapshot) merged = applyListingSnapshot(merged, entry.result.listingSnapshot);
                setResult(merged);
                if (!usesGradedQueue(criteria)) setPlannedChecks(n => Math.max(n, merged.identityCandidateIds?.length ?? 0));
                workflow.current = { data: merged, criteria: same ? workflow.current!.criteria : criteria, reviews: retained };
                if (first) { first = false; onFirstBatch?.(merged, criteria); }
            } },
            phase: (value, total) => { if (active()) { if (value === "reviewing") setPlannedChecks(previous => Math.max(previous, total)); setPhase(value); setReviewMode(value === "reviewing" ? "initial" : "deep"); setReviewBusyIds([]); } },
            started: id => { if (active()) {
                setReviewBusyIds(previous => [...previous, id]);
                const source = workflow.current?.data, listing = source && [...source.verified, ...source.candidates].find(item => item.id === id), image = listing?.image;
                // A listing that already has a first look is back for its condition check.
                const look = usesGradedQueue(workflow.current?.criteria ?? criteria) ? "label" as const : workflow.current?.reviews[id]?.result ? "condition" as const : "identity" as const;
                if (image) setCheckedPhotos(previous => startCheck(previous, { id, image, title: listing?.title, look }));
            } },
            reviewed: (id, entry) => { if (active() && workflow.current) {
                setReviewStates(previous => ({ ...previous, [id]: entry }));
                const source = workflow.current.data;
                const listing = entry.result?.listingSnapshot ?? [...source.verified, ...source.candidates].find(row => row.id === id);
                setCheckedPhotos(previous => {
                    const verdict = photoCheckNote(entry);
                    if (previous.some(photo => photo.id === id))
                        return previous.map(photo => photo.id === id ? { ...photo, ...verdict } : photo);
                    // A resumed search replays its saved checks without a "started" event.
                    if (!listing?.image) return previous;
                    return [...previous, { id, image: listing.image, title: listing.title,
                        look: entry.result?.reviewStage === "condition" ? "condition" : "identity", ...verdict }];
                });
                const snapshot = entry.result?.listingSnapshot, searchId = workflow.current.data.searchId;
                if (snapshot) setResult(previous => previous?.searchId === searchId ? applyListingSnapshot(previous, snapshot) : previous);
                setReviewBusyIds(previous => previous.filter(value => value !== id));
                const retained = workflow.current;
                workflow.current = { ...retained, data: snapshot ? applyListingSnapshot(retained.data, snapshot) : retained.data,
                    reviews: { ...retained.reviews, [id]: entry } };
            } },
            resolved: group => { if (active() && workflow.current) {
                workflow.current = { ...workflow.current, criteria: group.criteria };
                const next = fieldsFor(group.criteria);
                setForm(next); setSubmitted(JSON.stringify(next)); setResultCriteria({ ...next, year: group.criteria.year ?? 0 });
                setPlan({ input: originalIntent.current?.input ?? criteria.name, criteria: group.criteria, year: group.card.year, source: "ai",
                    requiresReview: false, catalogStatus: "matched", choices: [group.card], notes: [] });
                setSelectedCatalogId(group.card.catalogId); setChoicesOpen(false); setPrintingGroups([]);
                originalIntent.current = { input: originalIntent.current?.input ?? criteria.name, name: group.card.name };
            } },
        };
        setInterruptedId(null);
        const result = await streamSearchRun(route, body, handlers, request.signal, onResponse).catch(cause => {
            if (active() && workflow.current && (cause instanceof SearchInterrupted || pendingSearch() === workflow.current.data.searchId)) {
                setInterruptedId(workflow.current.data.searchId);
                setReviewBusyIds([]);
            }
            throw cause;
        });
        if (active() && result.kind === "stopped") {
            setReviewBusyIds([]); setCompletion(null); setSearchStopped(true);
        }
        if (result.kind !== "outcome" || !active() || !workflow.current) return result;
        const { outcome } = result, searchId = workflow.current.data.searchId;
        workflow.current = { ...workflow.current, criteria: outcome.criteria, reviews: outcome.reviews };
        setReviewStates(outcome.reviews); setReviewBusyIds([]); setPrintingGroups(outcome.groups);
        void fetchSearchCost(searchId).then(cost => { if (active()) setSearchCost(cost); }, () => {});
        setSearchBuild(outcome.build);
        setCanContinue(outcome.canContinue !== false);
        setCompletion(outcome.status); setAutoReviewNote(outcome.note); setDealEvaluation(outcome.evaluation);
        const fields = fieldsFor(outcome.criteria);
        setResultCriteria({ ...fields, year: outcome.criteria.year ?? 0 });
        return result;
    }
    /** Reattach to a search after a refresh. A finished run replays; a running one continues. */
    async function resumeSearch() {
        if (!resumeId || busy) return;
        const current = ++seq.current, request = new AbortController();
        controller.current = request;
        setBusy(true); setError(""); setPhase("searching");
        try {
            await executeRun("run/continue", { searchId: resumeId }, { ...initial, year: 0 } as unknown as CardSearchRequest, request, current, (data, criteria) => {
                if (data.shippingDestination !== knownZip.current) { stopSearchRun(data.searchId); request.abort(); setError("The delivery ZIP changed. Run a new search for current prices."); return; }
                const fields = fieldsFor(criteria);
                setResumeId(null); setForm(fields); setSubmitted(JSON.stringify(fields));
                if (fields.set && fields.number) setBoxWords({ name: fields.name, set: fields.set, number: fields.number, year: criteria.year });
                setResultCriteria({ ...fields, year: criteria.year ?? 0 });
            });
        } catch (cause) {
            if (current === seq.current && !request.signal.aborted) {
                setResumeId(pendingSearch());
                setError(cause instanceof Error ? cause.message : "This search could not resume.");
            }
        } finally { if (current === seq.current) setBusy(false); }
    }
    async function continueWorkflow(selected?: PrintingGroup) {
        const saved = workflow.current;
        if (!saved || busy || destinationChanged) return;
        controller.current?.abort(); const request = new AbortController(); controller.current = request; const current = ++seq.current;
        setBusy(true); setCompletion(null); setSearchCost(null); setError(""); setAutoReviewNote(""); setSearchStopped(false); setPrintingGroups([]);
        if (usesGradedQueue(saved.criteria)) setDealEvaluation(null);
        try { await executeRun("run/continue", { searchId: saved.data.searchId, ...(selected && { selected: selected.key }) }, saved.criteria, request, current); }
        catch (cause) { if (current === seq.current && !request.signal.aborted) setError(cause instanceof Error ? cause.message : "Analysis could not continue."); }
        finally { if (current === seq.current) setBusy(false); }
    }
    function chooseListingType(next: ListingType) {
        listingTypeNow.current = next; setListingType(next);
        if (next === "buy-now") { auctions.reset(); auctionWindow.current = 10; }
    }
    function newSearch() {
        auctionWindow.current = 10;
        controller.current?.abort(); controller.current = null;
        const current = ++seq.current;
        clearReviews();
        // Keep a collector's explicit choice across cards. A condition parsed from one query belongs to that card.
        const keepCondition = form.grader === "raw" && manualFields.current.has("condition") && form.condition !== "any";
        setBoxWords(null); titleParts.current = { set: "", number: "" };
        originalIntent.current = null; manualFields.current.clear(); changedAfterText.current.clear();
        if (keepCondition) manualFields.current.add("condition");
        setForm(keepCondition ? { ...initial, condition: form.condition } : initial); setPlan(null); setSelectedCatalogId(null);
        setChoicesOpen(true); setOpenOption(null); setResult(null); setSubmitted(""); setBusy(false); setCompletion(null);
        setAutoReviewNote(""); setError(""); setSearchStopped(false); setDestinationChanged(false);
        setCandidatesOpen(false); setShownCandidates(6);
        requestAnimationFrame(() => {
            if (current !== seq.current) return;
            searchField.current?.focus();
            searchField.current?.scrollIntoView({ block: "center", behavior: "auto" });
        });
    }
    function reviewControls(listing: Listing): ReviewControls {
        return { state: reviewStates[listing.id], loading: reviewBusyIds.includes(listing.id), queued: busy && !excludedReview(reviewStates[listing.id]?.result),
            loadingMode: reviewStates[listing.id]?.result ? "deep" : "initial",
            onStop: cancel,
            onLoadDetails: () => void loadListingDetails(listing), detailsLoading: galleryStates[listing.id]?.loading, detailsError: galleryStates[listing.id]?.error };
    }
    function refineSearch(field: "edition" | "finish") {
        focusOption(field);
    }
    const changed = result && submitted !== JSON.stringify(form);
    const ranked = result ? rankOffers(result, reviewStates, resultCriteria as unknown as CardSearchRequest | null, true, dealEvaluation ?? undefined) : null;
    const freshResults = Boolean(resultCriteria) && !changed && !destinationChanged;
    const canReattach = freshResults && interruptedId !== null && result?.searchId === interruptedId;
    const recommendations = freshResults && (!busy || form.grader !== "raw") ? ranked?.recommendations ?? [] : [];
    const showingProgressPicks = busy && recommendations.length > 0;
    // The reveal: when a search finishes with a verified deal, the winner gets one foil pass.
    const topPickId = !busy && completion === "complete" ? recommendations[0]?.listing.id : undefined;
    useEffect(() => {
        const finished = wasBusy.current && !busy;
        wasBusy.current = busy;
        if (!finished || !topPickId) return;
        setRevealId(topPickId);
        const timer = window.setTimeout(() => setRevealId(null), 2600);
        return () => window.clearTimeout(timer);
    }, [busy, topPickId]);
    useSearchOrbit(searchBar, busy ? "running" : error ? "error" : completion === "complete" && recommendations.length > 0 ? "done" : "idle", phase);
    const checked = Object.values(reviewStates).flatMap(entry => entry.result ? [entry.result] : []);
    const matchedCount = checked.filter(review => review.analysisOutcome === "assessed" && !excludedReview(review) &&
        review.printingStatus !== "conflicting" && (review.identityTriage === "plausible" || review.identityStatus === "confirmed")).length;
    const invalidCount = checked.filter(review => review.analysisOutcome === "invalid-response").length;
    const missingPhotos = checked.filter(review => review.analysisOutcome === "no-usable-photos").length;
    const missingTotals = checked.filter(review => review.identityTriage === "plausible" && review.refreshedTerms?.total == null).length;
    const displayedCompletion = completion;
    // A pick is explained against the whole field only once every copy is checked.
    const pickProvisional = busy || searchStopped || (completion === "partial" && !dealEvaluation?.recommendations.length) || completion === "limited";
    // The price rail places each listing at its delivered total when shipping is quoted, else its listed price; a recommendation's checked total wins.
    const railListings: RailListing[] = (() => {
        if (!result) return [];
        const checked = new Map(recommendations.map(item => [item.listing.id, item.listing.total]));
        return [...result.verified, ...result.candidates].flatMap(listing => {
            const total = checked.get(listing.id) ?? listing.total, price = total ?? listing.price;
            return price != null && price > 0 ? [{ id: listing.id, image: listing.image, price, delivered: total != null }] : [];
        });
    })();
    // Until the AI has read the request, a grade typed in the search text already
    // makes this a graded search on screen: stage labels, card type and headline.
    const slab = form.grader !== "raw" ? { grader: form.grader, grade: form.grade } : busy ? typedGrade : null;
    const graded = slab !== null;
    const incompleteRaw = !graded && (completion === "partial" || completion === "limited" || searchStopped || Boolean(error));
    const comparedForDisplay = ranked?.compared ?? [];
    const explanations = !pickProvisional && recommendations.length ? explainPicks(recommendations, comparedForDisplay, reviewStates, dealEvaluation?.evaluatedListingIds.length ?? matchedCount) : new Map<string, PickExplanation>();
    // Keep graded alternatives in delivered-price order after label and quote checks.
    const checkedCopy = (id: string) => { const review = reviewStates[id]?.result;
        return Boolean(review && !excludedReview(review) && review.reviewStage === "condition" && review.analysisOutcome === "assessed"); };
    // Raw results expose only the finalists whose current offer was checked.
    // Other assessed copies may still have only a held search-page quote.
    const remaining = graded ? ranked?.rows.filter(item => checkedCopy(item.id) && !recommendations.some(pick => pick.listing.id === item.id)) ?? [] : [];
    if (graded) remaining.sort((a, b) => {
        const price = (item: SearchListing) => reviewStates[item.id]?.result?.eligibleForComparison ? item.total : null;
        return (price(a) ?? Infinity) - (price(b) ?? Infinity);
    });
    const priceOnly = (item: SearchListing) => graded && item.gradedQuote === "available" && !reviewStates[item.id];
    const deferred = (item: SearchListing) => graded && item.detailStatus === "summary" && !reviewStates[item.id];
    const deferredCount = ranked?.rows.filter(deferred).length ?? 0;
    const priceOnlyCount = ranked?.rows.filter(priceOnly).length ?? 0;
    const setAside = ranked?.rows.filter(item => !priceOnly(item) && !deferred(item) && !checkedCopy(item.id) && !recommendations.some(pick => pick.listing.id === item.id)) ?? [];
    const identifiedCount = Object.values(reviewStates).filter(entry => entry.result).length;
    const assessedCount = Object.values(reviewStates).filter(entry => entry.result?.reviewStage === "condition" && entry.result.analysisOutcome === "assessed").length;
    const conditionLabel = !slab ? conditionNames[form.condition as RawConditionFilter] : `${slab.grader} ${slab.grade}`;
    const editionLabel = editionLabels[form.edition] ?? form.edition;
    const priceValue = form.minPrice && form.maxPrice ? `$${form.minPrice}–$${form.maxPrice}` : form.minPrice ? `From $${form.minPrice}` : form.maxPrice ? `Up to $${form.maxPrice}` : "Any";
    // A chip you have set is filled and carries a small picture; a chip left on Any stays a quiet outline.
    const selectedArt = selectedCard && catalogArtwork(selectedCard, form.edition, form.finish);
    const optionChips: { key: OptionKey; label: string; value: string; set?: boolean; swatch?: string; meter?: number }[] = [
        { key: "card", label: "Card type", value: !slab ? "Ungraded" : `${slab.grader} ${slab.grade}`, set: Boolean(slab) },
        ...(!slab ? [{ key: "condition" as const, label: "Condition", value: form.condition === "any" ? "Any" : conditionLabel,
            set: form.condition !== "any", meter: form.condition.includes("mint") ? 4 : form.condition === "lightly-played" ? 3 : form.condition === "moderately-played" ? 2 : form.condition === "heavily-played" ? 1 : undefined }] : []),
        { key: "price", label: "Price", value: priceValue, set: priceValue !== "Any" },
        { key: "printing", label: "Printing", value: selectedCard && !choicesOpen ? `${selectedCard.set} ${selectedCard.number}` : [form.set, form.number].filter(Boolean).join(" ") || "Any",
            set: Boolean(selectedCard && !choicesOpen || form.set || form.number) },
        { key: "finish", label: "Finish", value: form.finish === "any" ? "Any" : finishLabels[form.finish as keyof typeof finishLabels] ?? form.finish, set: form.finish !== "any", swatch: form.finish },
        { key: "edition", label: "Edition", value: form.edition === "any" ? "Any" : editionLabel, set: form.edition !== "any" },
    ];
    const showSummary = !busy && Boolean(result && displayedCompletion && freshResults);
    const photoChecked = Object.values(reviewStates).filter(entry => entry.result?.photos.length).length;
    // Once a search starts the heading folds away, so the search box and progress sit at the top at every width.
    const folded = busy || Boolean(result);
    // Progress sits above the results; a finished summary comes after them in the page (beside them on wide screens).
    const statusBlock = <>
        <div ref={statusPanel} data-state={busy ? "running" : displayedCompletion ?? undefined} className={busy ? styles.progressShell : styles.completionPanel} {...(!busy && { role: "status", "aria-live": "polite", "aria-atomic": true })}>
            {busy ? <SearchProgress graded={graded} stage={phase} found={result?.searched ?? 0} planned={plannedChecks} identified={identifiedCount}
                matched={matchedCount} assessed={assessedCount} photos={checkedPhotos} listings={railListings} hasPicks={showingProgressPicks} onStop={cancel} />
                : result && displayedCompletion && freshResults ? <>
                    <div className={styles.summaryCard}>
                        {selectedArt && <StockPhoto {...selectedArt} where="find" alt="" />}
                        <div><strong>{selectedCard?.name ?? result.query}</strong>{selectedCard && <span>{[selectedCard.set, selectedCard.number, form.finish !== "any" && finishLabels[form.finish as keyof typeof finishLabels]].filter(Boolean).join(" · ")}</span>}</div>
                    </div>
                    <div className={styles.summaryStages} data-done={displayedCompletion === "complete" || displayedCompletion === "partial" || undefined} data-success={displayedCompletion === "complete" && recommendations[0]?.listing.total != null || undefined} aria-hidden="true"><i /><i /><i /><i /><i /></div>
                    <div className={styles.summaryText}>
                        <strong>{displayedCompletion === "complete" ? "Deal comparison complete" : displayedCompletion === "limited" ? "Search budget reached" : displayedCompletion === "needs-selection" ? "Choose a version to continue" : displayedCompletion === "partial" ? recommendations.length ? "Search finished" : "No recommendation from this search" : displayedCompletion === "no-listings" ? "No listings found" : "No recommendation from this search"}</strong>
                        {displayedCompletion === "complete" && recommendations[0]?.listing.total != null && <p className={styles.summaryBest}>Best deal {money(recommendations[0].listing.total)} with shipping</p>}
                        <p>{result.searched.toLocaleString("en-US")} listings read. {photoChecked.toLocaleString("en-US")} checked in the seller photos.</p>
                    </div>
                    {gate?.admin && <div className={styles.summaryAdmin}><span>Search details <em>Admin only</em></span>
                        <p>{result.detailChecks} detail checks{searchCost !== null && ` · ${searchCostText(searchCost.costUsd)}${searchCost.ebayCalls !== null ? ` · ${searchCost.ebayCalls.toLocaleString("en-US")} eBay ${searchCost.ebayCalls === 1 ? "call" : "calls"}` : ""}`}{searchBuild && ` · Build ${searchBuild}`}</p></div>}
                    <div className={styles.summaryActions}>
                        <button type="button" className={styles.quietButton} onClick={newSearch}>New search</button>
                        {!gate?.signedOut && <button type="button" className={styles.quietButton} onClick={onShippingSettings}>{shippingError ? "Check shipping settings" : zip ? `Ships to ${zip} · Change` : "Add shipping ZIP"}</button>}
                    </div>
                </> : null}
        </div>
    </>;
    return <section className={styles.root} aria-label="Pokémon card search">
        <div className={styles.introFold} data-folded={folded || undefined} inert={folded}><div className={styles.introInner}><div className={styles.intro}>
            <div>
                <h2>Find the best <span className={styles.heroFoil} {...foilTilt}>copy.</span></h2>
                <p className={styles.description}>{slab ? `Compare offers for the same printing in ${slab.grader} ${slab.grade}, including shipping.` : "Compare seller photos, card condition and the total with shipping."}</p>
            </div>
            <div className={styles.fan} aria-hidden="true">
                <img src="/favorites/swsh7-215.png" alt="" /><img src="/favorites/sv3pt5-199.png" alt="" /><img src="/favorites/base1-4.png" alt="" />
            </div>
        </div></div></div>
        <form ref={searchForm} className={styles.searchForm} onSubmit={event => void search(event)} aria-busy={busy}
            onKeyDown={event => {
                if (event.key === "Escape" && openOption && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    closeOption();
                }
            }}>
            <div ref={searchBar} className={styles.searchRow}><span className={orbitStyles.glow} aria-hidden="true" />
                <label className={styles.searchInput}><SearchIcon /><span className={styles.visuallyHidden}>Card name</span><textarea id="card-name" ref={searchField} name="card-name" rows={1} enterKeyHint="search" autoComplete="off" placeholder="Try 1999 Charizard holo" maxLength={240} required value={boxText}
                    onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); if (!event.repeat) event.currentTarget.form?.querySelector<HTMLButtonElement>("button[type=submit]")?.click(); } }}
                    onChange={event => update("name", event.target.value.replace(/[\r\n]+/g, " "))} /></label>
                <SearchButton graded={graded} busy={busy} stage={phase} work={{ planned: plannedChecks, identified: identifiedCount, matched: matchedCount, assessed: assessedCount }}
                    partial={completion === "partial" || completion === "limited"} picks={recommendations.length} onStop={cancel} onShowPicks={() => { resultsHeading.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" }); resultsHeading.current?.focus({ preventScroll: true }); }} />
            </div>
            <div className={styles.chipRow}><div className={styles.chips}>
                {optionChips.map((chip, index) => <button key={chip.key} type="button" className={styles.chip} data-set={chip.set || undefined} style={{ "--i": index } as CSSProperties} {...orbitHandlers}
                    aria-expanded={openOption === chip.key} aria-controls="search-option-panel" onClick={event => {
                        if (openOption === chip.key) setOpenOption(null);
                        else if (event.detail === 0) focusOption(chip.key);
                        else setOpenOption(chip.key);
                    }}>
                    {chip.key === "printing" && !choicesOpen && selectedArt && <StockPhoto {...selectedArt} where="find" className={styles.chipThumb} alt="" />}
                    {chip.set && chip.swatch && <span className={styles.chipSwatch} data-finish={chip.swatch} aria-hidden="true" />}
                    {chip.set && chip.meter && <span className={styles.chipMeter} aria-hidden="true">{[1, 2, 3, 4].map(step => <i key={step} data-on={step <= chip.meter! || undefined} />)}</span>}
                    <span className={styles.chipLabel}>{chip.label}</span><span className={styles.chipValue}>{chip.value}</span>
                    <svg className={styles.chevron} aria-hidden="true" width="12" height="12" viewBox="0 0 12 12"><path d="M3 4.5l3 3 3-3" stroke="currentColor" strokeWidth="1.6" fill="none" /></svg>
                </button>)}
                {!gate?.signedOut && <button type="button" className={styles.chip} data-set={zip ? "true" : undefined} aria-label={zip ? `Ships to ${zip}. Change ZIP` : "Add shipping ZIP"}
                    onClick={() => shippingError ? onShippingSettings() : setZipPrompt("edit")}><svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z" /><circle cx="12" cy="10" r="2.5" /></svg>{shippingError ? "Check ZIP" : zip ?? "Add ZIP"}</button>}</div>
                <span className={styles.chipsEnd}>
                    <ListingTypeSwitch value={listingType} onChange={chooseListingType} />
                    {gate?.hint && <span className={styles.balanceHint}>{gate.hint}</span>}
                    {(form.name || result || plan) && <button type="button" className={styles.quietButton} onClick={newSearch}>New search</button>}
                </span>
            </div>
            <div className={styles.slide} data-open={openOption ? "true" : undefined}><div className={styles.slideInner} inert={!openOption}>
                <div ref={optionPanel} id="search-option-panel" role="group" aria-label={optionChips.find(chip => chip.key === shownOption)?.label} data-option={shownOption} className={styles.optionPanel}>
                    <button type="button" className={styles.closePanel} aria-label="Close options" onClick={closeOption}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><path d="M4 10l4-4 4 4" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" /></svg></button>
                    {shownOption === "card" && <>
                        <div><p className={styles.panelTitle}>Card type</p><div className={styles.choiceGrid}>{([["raw", "Ungraded"], ["PSA", "PSA"], ["CGC", "CGC"], ["BGS", "BGS"]] as const).map(([value, label]) => <button key={value} type="button" className={styles.choice} aria-pressed={form.grader === value} onClick={() => { update("grader", value); if (value !== "raw" && !labelGrades(value).includes(form.grade)) update("grade", "9"); }}>{label}</button>)}</div></div>
                        {form.grader !== "raw" && <div><p className={styles.panelTitle}>Grade on the label</p><div className={`${styles.choiceGrid} ${styles.gradeGrid}`}>{labelGrades(form.grader).map(value => <button key={value} type="button" className={`${styles.choice} ${styles.number}`} aria-pressed={form.grade === value} onClick={() => update("grade", value)}>{value}</button>)}</div></div>}
                        <p className={styles.panelNote}>{graded ? "We read the label in seller photos and compare prices for the same grade and printing. Premium and qualified labels are excluded." : "Choose a grading company to compare graded cards."}</p>
                    </>}
                    {shownOption === "condition" && <>
                        <div><p className={styles.panelTitle}>Condition</p><div className={styles.choiceGrid}>{rawConditionFilters.map(value => <button key={value} type="button" className={styles.choice} aria-pressed={form.condition === value} onClick={() => update("condition", value)}>{conditionNames[value]}</button>)}</div></div>
                        <p className={styles.panelNote}>We estimate condition from seller photos. Mint is PSA 9–10. Near mint is PSA 7–8.</p>
                    </>}
                    {shownOption === "price" && <>
                        <fieldset className={styles.priceRange} aria-describedby={budgetError ? "price-range-help price-range-error" : "price-range-help"}>
                            <legend className={styles.panelTitle}>Price range</legend>
                            <div className={styles.priceFields}>
                                <label htmlFor="card-min-price">Min ($)<input id="card-min-price" name="card-min-price" type="number" inputMode="decimal" min="0" step="0.01" placeholder="No minimum" value={form.minPrice} onChange={event => update("minPrice", event.target.value)} /></label>
                                <label htmlFor="card-max-price">Max ($)<input ref={maxPriceField} id="card-max-price" name="card-max-price" type="number" inputMode="decimal" min="0" step="0.01" placeholder="No maximum" value={form.maxPrice} aria-invalid={budgetError ? true : undefined} aria-describedby={budgetError ? "price-range-error" : undefined} onChange={event => update("maxPrice", event.target.value)} /></label>
                            </div>
                            {budgetError && <p id="price-range-error" className={styles.fieldError} role="status"><StatusIcon tone="error" />{budgetError}</p>}
                        </fieldset>
                        <p id="price-range-help" className={styles.panelNote}>Item plus quoted shipping, before tax. Leave either end blank for no limit.</p>
                    </>}
                    {shownOption === "printing" && <>
                        <div className={styles.priceFields}>
                            <label>Set<input name="card-set" placeholder="e.g. 151" maxLength={80} value={form.set} onChange={event => update("set", event.target.value)} /></label>
                            <label>Card number<input name="card-number" placeholder="e.g. 173/165" maxLength={25} value={form.number} onChange={event => update("number", event.target.value)} /></label>
                        </div>
                        <p className={styles.panelNote}>Optional. The card number is the surest way to find one printing.</p>
                    </>}
                    {shownOption === "finish" && <>
                        <div><p className={styles.panelTitle}>Finish</p><div className={styles.choiceGrid}>{([["any", "Any finish"], ["holo", "Holo"], ["reverse-holo", "Reverse holo"], ["non-holo", "Non-holo"]] as const).map(([value, label]) => <button key={value} type="button" className={styles.choice} aria-pressed={form.finish === value} onClick={() => update("finish", value)}>{label}</button>)}</div></div>
                        <p className={styles.panelNote}>Holo cards shine across the artwork; reverse holo shines everywhere but the artwork.</p>
                    </>}
                    {shownOption === "edition" && <>
                        <div><p className={styles.panelTitle}>Edition</p><div className={styles.choiceGrid}>{([["any", "Any edition"], ["unlimited", "Unlimited"], ["first-edition", "1st Edition"], ["shadowless", "Shadowless"]] as const).map(([value, label]) => <button key={value} type="button" className={styles.choice} aria-pressed={form.edition === value} onClick={() => update("edition", value)}>{label}</button>)}</div></div>
                        <p className={styles.panelNote}>Mostly matters for early sets. Look for the 1st Edition stamp in the seller photos.</p>
                    </>}
                </div>
            </div></div>
        {zipPrompt && <ZipPrompt current={zip} onClose={() => setZipPrompt(false)}
                onSaved={() => { const resume = zipPrompt === "search"; setZipPrompt(false); if (resume) void search(); }}
                onSkip={zipPrompt === "search" ? () => { skippedZip.current = true; setZipPrompt(false); void search(); } : undefined} />}
        </form>
        {plan && selectedCard && !choicesOpen && <section className={styles.yourCard} aria-labelledby="your-card-name">
            {/* The card's own art, blurred into a soft glow: each search gets its color from the card, not the palette. */}
            {selectedArt && <StockPhoto {...selectedArt} where="find" className={styles.artGlow} alt="" aria-hidden="true" referrerPolicy="no-referrer" />}
            <CatalogArtwork key={`art-${selectedCard.catalogId}`} card={selectedCard} edition={form.edition} finish={form.finish} pulled={pulledCard === selectedCard.catalogId} />
            <div key={`info-${selectedCard.catalogId}`} className={`${styles.yourCardInfo} ${pulledCard === selectedCard.catalogId ? styles.rolledIn : ""}`}>
                <p className={styles.matched}>The card you're after</p>
                <h3 id="your-card-name" ref={planHeading} tabIndex={-1}>{selectedCard.name}</h3>
                <dl className={styles.specs}>
                    <div><dt>Set</dt><dd>{selectedCard.set}</dd></div>
                    <div><dt>Number</dt><dd className={styles.number}>{selectedCard.number}</dd></div>
                    {selectedCard.year && <div><dt>Released</dt><dd className={styles.number}>{selectedCard.year}</dd></div>}
                    {selectedCard.finishes.length > 0 && <div><dt>{selectedCard.finishes.length > 1 ? "Finishes" : "Finish"}</dt><dd>{selectedCard.finishes.map(finish => finishLabels[finish]).join(" / ")}</dd></div>}
                </dl>
                <div className={styles.lookingFor}><span>Looking for</span>{!slab ? <><span className={styles.pill}>Ungraded</span><span className={styles.pill}>{conditionLabel}</span></> : <SlabLabel grader={slab.grader} grade={slab.grade} size="sm" />}<span className={styles.pill}>{editionLabel}</span></div>
                <div className={styles.notThis}><span>Not this card?</span>
                    {plan.choices.filter(card => card.catalogId !== selectedCard.catalogId).slice(0, 3).map(card => <button key={card.catalogId} type="button" className={styles.altCard} {...orbitHandlers} onClick={() => { setPulledCard(card.catalogId); chooseCard(card); }}>
                        <StockPhoto {...catalogArtwork(card, form.edition, form.finish)} where="find" wrapperClass={styles.peek} alt="" width="54" height="75" decoding="async" referrerPolicy="no-referrer" />
                        <span>{card.name}, {card.set} {card.number}</span></button>)}
                    {plan.choices.length > 4 ? <button type="button" className={styles.quietButton} onClick={() => setChoicesOpen(true)}>See all {plan.choices.length}</button> : plan.choices.length <= 1 && <button type="button" className={styles.quietButton} onClick={() => { searchField.current?.focus(); searchField.current?.select(); }}>Edit the search</button>}
                </div>
                {!gate?.signedOut && selectedCard.catalogId.startsWith("pkmnprices-") && <button type="button" className={`${styles.quietButton} ${styles.goLink} ${styles.valueLink}`} onClick={() => setValueOpen(true)}>See its value</button>}
                {plan.requiresReview && !busy && !result && <p className={styles.nextHint}>Choose a finish above, then find deals.</p>}
            </div>
        </section>}
        {selectedCard?.catalogId.startsWith("pkmnprices-") && <Drawer open={valueOpen} onClose={() => setValueOpen(false)} title={`${selectedCard.name} · ${selectedCard.set} ${selectedCard.number}`}>
            {valueOpen && <AnyCardValue key={JSON.stringify([selectedCard.catalogId, form.finish, form.edition])}
                catalogId={selectedCard.catalogId} finishes={selectedCard.finishes}
                edition={form.edition === "first-edition" || form.edition === "shadowless" || form.edition === "unlimited" ? form.edition : selectedCard.edition}
                finish={form.finish !== "any" ? form.finish as "holo" : undefined}
                target={slab && ["PSA", "CGC", "BGS"].includes(slab.grader) ? { kind: "graded", grader: slab.grader as "PSA", grade: slab.grade, qualifier: null }
                    : { kind: "raw", condition: valueConditionForFilter(form.condition as RawConditionFilter) ?? "any" }} />}
        </Drawer>}
        {plan && !choosingPrinting && !(selectedCard && !choicesOpen) && <section className={`${styles.interpretation} ${plan.choices.length && !selectedCard ? styles.pickPrompt : ""}`} aria-label="Choose your card">
            <div className={styles.selectionHeader}><h3 ref={planHeading} tabIndex={-1}>{plan.choices.length > 0 && !selectedCard && <span className={styles.pickBadge}>Step 2</span>}{plan.choices.length ? "Which card is yours?" : "Check your search"}</h3>
                {selectedCard && <button type="button" className={styles.quietButton} onClick={() => setChoicesOpen(false)}>Keep {selectedCard.name}</button>}</div>
            <p>{plan.truncated ? "Showing some matches. Add the set or card number if yours is missing." : plan.choices.length ? `We found ${plan.choices.length === 1 ? "a match" : `${plan.choices.length} matches`}. Pick yours to start comparing listings.` : graded ? "Add the set and card number. Graded copies are compared for one exact printing." : "Add a set or card number to narrow these results."}</p>
            {plan.choices.length > 0 && <div className={styles.catalogChoices}>{plan.choices.map(card => <button key={card.catalogId} type="button" onClick={() => chooseCard(card)} aria-pressed={selectedCatalogId === card.catalogId}>
                <StockPhoto {...catalogArtwork(card, form.edition, form.finish)} where="find" wrapperClass={styles.choiceThumb} alt="" width="54" height="75" decoding="async" referrerPolicy="no-referrer" />
                <span className={styles.choiceText}><strong>{card.name} · {card.number}</strong><span>{card.set}{card.year ? ` · ${card.year}` : ""}{card.finishes.length ? ` · ${card.finishes.map(finish => finishLabels[finish]).join(" / ")}` : ""}</span></span>
                <span className={styles.choiceGo} aria-hidden="true">Select →</span>
            </button>)}</div>}
        </section>}
        {!busy && !error && !result && resumeId && !gate?.signedOut && knownZip.current !== undefined &&
            <button type="button" className={`${styles.textButton} ${styles.nextStep}`} onClick={() => void resumeSearch()}>Resume search</button>}
        {/* Finished searches get a summary rail: beside the results from 1180 px, after them on narrower screens. */}
        {listingType === "auction" && auctions.state.status !== "idle" && auctions.state.request ? <AuctionResults state={auctions.state}
            cardLabel={[resultCriteria?.name ?? form.name, resultCriteria?.number ?? form.number].filter(Boolean).join(" ") + (resultCriteria && resultCriteria.grader !== "raw" ? `, ${resultCriteria.grader} ${resultCriteria.grade}` : `, ${conditionLabel.toLowerCase()}`)}
            onWindowChange={showAuctionWindow}
            onRetry={() => void auctions.start({ ...auctions.state.request!, preparationId: undefined })}
            onBuyNow={() => { chooseListingType("buy-now"); void search(); }} /> :
        <div className={styles.lay} data-rail={showSummary || undefined}>
        {!showSummary && statusBlock}
        <div className={styles.layMain}>
        {choosingPrinting && <section className={`${styles.interpretation} ${styles.printingPicker}`} aria-label="Choose a photographed printing">
            <h3 ref={printingHeading} tabIndex={-1}>Which version are you looking for?</h3>
            <p>Choose a version from the seller photos to compare {graded ? "graded copies and prices" : "condition and price"}.</p>
            <div className={styles.catalogChoices}>{printingGroups.map(group => <button type="button" key={group.key} onClick={() => void continueWorkflow(group)}>
                <span className={styles.choiceText}><strong>{group.card.name} · {group.card.number}</strong><span>{group.card.set} · {!group.criteria.finish || group.criteria.finish === "any" ? "Any finish" : finishLabels[group.criteria.finish]} · {group.listingIds.length}{"\u00a0"}{group.listingIds.length === 1 ? "listing" : "listings"}</span></span>
                <span className={styles.choiceGo} aria-hidden="true">Select →</span>
            </button>)}</div>
        </section>}
        {/* The deal is called only once the search finishes; then the rail crowns it. */}
        {!busy && freshResults && displayedCompletion === "complete" && recommendations[0] && checkedPhotos.length > 0 && railListings.length > 1 &&
            <div className={styles.finishedRail}><PriceRail listings={railListings} photos={checkedPhotos} bestId={recommendations[0].listing.id} finished remaining={0} /></div>}
        {!busy && freshResults && (completion === "partial" && canContinue && (graded || !dealEvaluation?.recommendations.length) || searchStopped) && workflow.current && <button type="button" className={`${styles.textButton} ${styles.nextStep}`} onClick={() => void continueWorkflow()}>Finish checking</button>}
        {searchStopped && <p className={styles.notice} role="status">Search stopped. Completed analysis is retained; continue or start a new search.</p>}
        {limitNote && <p className={styles.limitNote} role="status">{limitNote}</p>}
        {error && <div className={styles.error} role="alert"><strong><StatusIcon tone="error" />Search update</strong><p>{error}</p>
            {!busy && <button type="button" className={`${styles.textButton} ${styles.nextStep}`}
                onClick={() => void (canReattach ? continueWorkflow() : resumeId && !result ? resumeSearch() : search())}>{canReattach || resumeId && !result ? "Resume search" : "Try search again"}</button>}
        </div>}
        {result && !choosingPrinting && !(error && !completion && !recommendations.length) && <section className={styles.results} aria-label="Search results">
            <div className={styles.resultsHeader}><div><h2 ref={resultsHeading} tabIndex={-1}>{busy ? recommendations.length ? graded ? "Verified copies so far" : "Copies that passed so far" : "Comparing current listings" : !freshResults ? "Previous search results" : ranked?.recommendations.length ? completion === "complete" ? "Your best deals" : graded ? "Verified copies" : "Copies that passed" : remaining.length ? "Listings found" : graded ? "No verified match" : incompleteRaw ? "Search incomplete" : form.condition === "mint" ? "No Mint copy passed the checks" : "No matching listing in this search"}</h2><p>{result.query}</p></div><p className={styles.timestamp}>Checked {time(result.checkedAt)}<br />{result.searched} listings scanned · {result.detailChecks} detail checks</p></div>
            {(changed || destinationChanged || !resultCriteria) && <p className={styles.notice} role="status">{destinationChanged ? "Shipping destination changed." : "Your search details have changed."} Search again for updated results.</p>}
            {result.priceRange && <p className={styles.appliedBudget}>Price range: {priceRangeLabel(result.priceRange)} total · before tax</p>}
            <p className={styles.resultNotice}>{!freshResults ? "These results belong to the previous search. Search again to compare your updated selection." : ranked?.recommendations.length ? graded ? busy ? "These copies passed the label and shipping checks. Prices may change as we check more offers." : "Matching copies are ranked by price with shipping, before tax." : "Compare the total price and photo-assessed condition. Recommended listings have a current price check." : busy ? "Your best deals appear here once the matching copies are checked." : remaining.length ? "Open a listing to see its seller photos and completed analysis." : graded ? (setAside.length ? "Review the listings set aside below to see why they didn’t qualify." : "We couldn’t verify an offer for this printing and grade.") : incompleteRaw ? "No offer was verified before checking stopped." : result.priceRange ? "No listing matched this card and price range." : "No matching offers passed the photo and price checks."}</p>
            {autoReviewNote && <p className={styles.autoReviewNote}>{autoReviewNote}</p>}
            {/* Keep partial coverage visible even when the completed checks produced picks. */}
            <details className={styles.searchCoverage}><summary>What was checked</summary>
                <p>We scanned {result.searched} eBay listings. We use seller photos to check {graded ? "the printing, grading company and label grade" : "the printing and condition"}. We compare matching offers by price with shipping before tax.</p>
                {!busy && !graded && identifiedCount > 0 && <p>{identifiedCount} photo checks · {matchedCount} possible matches · {assessedCount} condition reviews</p>}
                {!busy && !graded && invalidCount > 0 && <p>We couldn’t validate {invalidCount} photo results.</p>}
                {!busy && !graded && missingPhotos > 0 && <p>{missingPhotos} listings had no usable photos.</p>}
                {!busy && !graded && missingTotals > 0 && <p>{missingTotals} possible matches lacked a delivered price.</p>}
                {!busy && deferredCount > 0 && <p>We saw the asking price only for {deferredCount} other {deferredCount === 1 ? "listing" : "listings"}. Shipping and photos were not verified.</p>}
                {!busy && priceOnlyCount > 0 && <p>We checked prices and shipping for {priceOnlyCount} other {priceOnlyCount === 1 ? "listing" : "listings"} without reviewing the photos.</p>}
            </details>
            {!ranked?.recommendations.length && result.mode !== "discovery" && form.finish === "any" && <button type="button" className={`${styles.textButton} ${styles.nextStep}`} onClick={() => focusOption("finish")}>Choose a finish to narrow the comparison</button>}
            <LiveRanking live={busy && graded} className={styles.otherListings} label={busy || completion !== "complete" ? graded ? "Verified copies" : "Copies that passed" : "Your best deals"}>{recommendations.map(({ listing, label, reason, alternative }, index) => <ListingCard key={listing.id} listing={listing}
                compact={index > 0 && !busy && freshResults} rank={index + 1} pickTotal={recommendations[0]?.listing.total ?? null}
                pickGrade={reviewStates[recommendations[0]?.listing.id ?? ""]?.result?.conditionAssessment?.grade ?? null} reveal={revealId === listing.id} provisional={pickProvisional} recommendation={label} alternative={alternative} whyThisPick={reason} explanation={explanations.get(listing.id)} review={reviewControls(listing)} onRefineSearch={refineSearch} onAsk={(question, history) => askAboutListing(listing, question, history)} chatDisabled={!freshResults || !listingChatReady(listing, reviewStates[listing.id], busy)} chatDisabledReason="Waiting for this listing’s current details." />)}</LiveRanking>
            {freshResults && recommendations.length > 0 && !!dealEvaluation?.marketComparisons.length && <details className={styles.searchCoverage}>
                <summary>Recent sales for this printing</summary>
                <p>{graded ? "Sales are grouped by printing, grading company and grade. Sale prices may exclude shipping." : "Ungraded sales are separate from graded sales. A photo estimate is not a certified grade."}</p>
                {dealEvaluation.marketComparisons.map(comparison => <section key={JSON.stringify([comparison.identity, comparison.grader, comparison.grade])} aria-label={`${comparison.label}, ${comparison.identity.set}, ${comparison.identity.edition}`}>
                    <h3>{comparison.label} · {money(comparison.median)} median</h3>
                    <p>{comparison.identity.name} · {comparison.identity.set} · {comparison.identity.number} · {isOneEditionSet(comparison.identity.set) ? "" : `${{ unlimited: "Unlimited", "first-edition": "1st Edition", shadowless: "Shadowless" }[comparison.identity.edition]} · `} {{ holo: "Holo", "non-holo": "Non-holo", "reverse-holo": "Reverse holo" }[comparison.identity.finish]}</p>
                    <p>{comparison.sampleSize} recorded sale{comparison.sampleSize === 1 ? "" : "s"} · last {comparison.periodDays} days · checked {time(comparison.checkedAt)}</p>
                    <p>{comparison.note}</p>
                    <ul>{comparison.sales.slice(0, 3).map(sale => <li key={sale.id}><a href={sale.url} target="_blank" rel="noopener noreferrer">{money(sale.price)} · {new Date(sale.soldAt).toLocaleDateString()} · {sale.title}</a></li>)}</ul>
                </section>)}
            </details>}
            {!busy && remaining.length > 0 && <div className={styles.candidates}><button type="button" className={styles.candidateToggle} aria-expanded={candidatesOpen} aria-controls="candidate-listings" onClick={() => setCandidatesOpen(!candidatesOpen)}><span>{remaining.length} other checked {remaining.length === 1 ? "copy" : "copies"}</span><span aria-hidden="true">{candidatesOpen ? "−" : "+"}</span></button>{candidatesOpen && <div id="candidate-listings" className={styles.otherListings}>{remaining.slice(0, shownCandidates).map(item => <ListingCard key={item.id} listing={item} discovery={result.mode === "discovery"} recommendation={null} review={reviewControls(item)} onRefineSearch={refineSearch} onAsk={(question, history) => askAboutListing(item, question, history)} chatDisabled={!freshResults || !listingChatReady(item, reviewStates[item.id], busy)} chatDisabledReason="Chat becomes available after automatic photo identification." />)}</div>}</div>}
            {!busy && graded && setAside.length > 0 && <details className={styles.searchCoverage}><summary>{setAside.length} {setAside.length === 1 ? "listing" : "listings"} set aside</summary><p>These listings lacked a usable label, did not match the printing or fell outside your search settings.</p><ul>{setAside.map(item => <li key={item.id}><a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a>{reviewStates[item.id]?.result?.warnings[0] && <p>{reviewStates[item.id]!.result!.warnings[0]}</p>}</li>)}</ul></details>}
            {!busy && !incompleteRaw && !recommendations.length && !remaining.length && <div className={styles.noResults}><span className={styles.noResultsIcon}><SearchIcon /></span><p>{graded ? "Try the card name with its set and printed number." : result.priceRange ? "Try widening the price range or changing the condition to see more listings." : "Check the selected printing and condition, or search a shorter card name."}</p><button type="button" className={`${styles.textButton} ${styles.nextStep}`} onClick={() => searchField.current?.focus()}>Edit the search</button></div>}
            {candidatesOpen && remaining.length > shownCandidates && <button type="button" className={styles.textButton} onClick={() => setShownCandidates(value => value + 6)}>Show more listings ({shownCandidates} of {remaining.length} shown)</button>}
        </section>}
        </div>
        {showSummary && statusBlock}
        </div>}
        {!result && !busy && !plan && <FavoriteCards onChoose={chooseFavorite} onValue={gate?.signedOut ? undefined : setFavoriteValue} />}
        <Drawer open={favoriteValue !== null} onClose={() => setFavoriteValue(null)} title={favoriteValue ? `${favoriteValue.name} · ${favoriteValue.set} ${favoriteValue.number}` : ""}>
            {favoriteValue && <CardValueLookup card={favoriteValue} finish={favoriteValue.finish as "holo"} />}
        </Drawer>
        <details className={styles.searchCoverage}><summary>{graded ? "About graded cards" : "About condition estimates"}</summary>{graded ? <p>We read the grading company and grade from the same label, then check the card, set, number, edition and finish. We compare matching copies by price plus shipping. A certificate number is optional. Photos cannot prove authenticity.</p> : <p>Condition and estimated grades describe what is visible in seller photos. They are not professional grades or authentication, and hidden wear can affect the actual condition. Certified slab grades are shown separately. Recommended copies receive automatic identity and condition checks before the final deal comparison.</p>}</details>
        <p className={styles.footnote}>Independent collector’s tool. Not affiliated with Pokémon or eBay. No purchases or bids are placed here.</p>
    </section>;
}
