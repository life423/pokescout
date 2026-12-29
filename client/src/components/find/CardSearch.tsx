import { searchEstimate } from "./search-estimate.ts";
import { CONDITION_NAMES, valueConditionForFilter } from "../../../../shared/photo-grade.ts";
import type { RawConditionFilter } from "../../../../shared/card-search.ts";
import { catalogPhotosForEdition, isAppImage, isOneEditionSet, isVerifiedCatalogPhoto, referenceEdition } from "../../../../shared/catalog-photo.ts";
import { StockPhoto, useStockPhoto } from "../common/StockPhoto.tsx";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { fetchSearchCost, fetchShippingDestination } from "../../api";
import { SHIPPING_DESTINATION_REVISION, SHIPPING_DESTINATION_SAVED } from "../account/ShippingDestination";
import { ZipPrompt } from "./ZipPrompt";
import { useCardPeek } from "./card-peek.ts";
import { useReadingPlace } from "./reading-place.ts";
import { tookText } from "./search-time.ts";
import { scanDetails, scannedGrade, scanReleaseYear, choiceText, conditionNames, editionLabels, fieldsFromWords, finishLabels, initialSearch as initial, kindFields, type ChoiceKind, type SearchInput } from "./search-fields.ts";
import { compareCardNumbers } from "../../../../shared/card-number.ts";
import { cardName, readSearchWords, wordFields, wordsFor, withWords } from "../../../../shared/search-words.ts";
import { editionsOf, isTwoEditionSet } from "../../../../shared/catalog-photo.ts";
import { useCardSets } from "./card-sets.ts";
import { coverImages, onlySet } from "./set-picks.ts";
import type { Suggestion } from "../../../../shared/suggestions.ts";
import { SuggestionPanel } from "../common/CardPicks.tsx";
import { useSuggesting, useSuggestions } from "../common/smart-suggest.ts";
import { FindScan } from "./FindScan";
import { canScanCards } from "../../photo-capture.ts";
import type { PrintingOption, ValueTarget } from "../../api";
import { SearchBox, type SearchPrompt } from "./SearchBox";
import type { ChosenSet } from "./SetPicks.tsx";
import { SearchChoices } from "./SearchChoices";
import { isBackupScan } from "../../../../shared/backup-scan.ts";
import { scanSources } from "./ChoiceCard";
import styles from "./CardSearch.module.css";
import { closeKeyboard } from "../../keyboard.ts";
import { useBack } from "../../back.ts";
import { searchOnUpdatedPage, useHold } from "../../update.ts";
import { FavoriteCards } from "./FavoriteCards";
import type { Favorite } from "./favorites.ts";
import { orbitHandlers, useSearchOrbit } from "./orbit.ts";
import { foilTilt } from "../../foil.ts";
import { SearchProgress } from "./SearchProgress";
import { startCheck, type CheckedPhoto, type PricedListing } from "./search-progress-view";
import { filledSpots, keptCopies, leftToCheck, searchSpots } from "./cards-to-beat";
import { CardsToBeat } from "./CardsToBeat";
import { copyTerms } from "./leader-facts";
import { SearchButton } from "./SearchButton";
import { StatusIcon } from "../common/StatusIcon";
import { LiveRanking } from "./LiveRanking";
import { SlabLabel } from "../common/SlabLabel";
import { Drawer } from "../common/Drawer";
import { OpenInPlace } from "../common/OpenInPlace";
import { usePhone } from "../../phone";
import { FindCardValue } from "./FindCardValue";
import { CardValueLookup } from "../value/ScanValue";
import { lowestCheckedPick, salesCaution } from "./price-context.ts";
import { daysBetween } from "../../../../shared/sale-price.ts";
import { pickedPrinting, salesLikePick, type PickedPrinting } from "./pick-price.ts";
import { editionOf, SearchListingCard as ListingCard, type Chats, type OpenListing, type ReviewState, type ReviewControls } from "./SearchListingCard";
import { explainPicks, type PickExplanation } from "./pick-explanation.ts";
import { listingChatReady, selectedReference, interpretationText, photoCheckNote, checkCounts, cardTitle, splitTitle } from "./search-workflow";
import { applyListingSnapshot, excludedReview, rankOffers, type PrintingGroup, type RecentSales, type SalesSource, type ReviewEntry, type WorkflowStatus } from "../../../../shared/search-pipeline.ts";
import { PHOTO_GRADES_SHOWN } from "../../../../shared/photo-grades.ts";
import { usesGradedQueue } from "../../../../shared/graded-queue.ts";
import { useHeldPlace } from "./held-place.ts";
import { finishedSearch, pendingSearch, rememberSearch, resumeLabel, SearchInterrupted, streamSearchRun, type SearchRunHandlers } from "./search-run.ts";
import { askedIsOver, askedSearch, finishStops, nextTurn, noteAsked, stopSearch, thisPage } from "./stop-search.ts";
import { type CardSearchRequest, type CardSearchResponse, type SearchListing } from "../../../../shared/card-search.ts";
import type { SearchPlan, CatalogChoice } from "../../../../shared/search-plan.ts";
import { afterArtworkFilterEdit, artworkConflict, artworkKey, fitsArtworkFilters, intentForPlan,
    planForPick, reviewOnRetry, selectionForPlan, type PickerPlan } from "./artwork-selection";
import { DEFAULT_SHIPPING_PLACE, validShippingZip, type ShippingZip } from "../../../../shared/shipping-zip.ts";
import type { ListingReviewMode } from "../../../../shared/listing-review.ts";
import type { DealEvaluation } from "../../../../shared/deals.ts";
import type { ListingChatMessage, ListingChatResponse } from "../../../../shared/listing-chat.ts";
import { stopPendingListingRequests, type GalleryLoadStates } from "./listing-request-cancellation.ts";
import { AuctionResults } from "../auctions/AuctionResults";
import type { ListingType } from "../auctions/ListingTypeSwitch";
import { useAuctionRun } from "../auctions/useAuctionRun.ts";
import type { AuctionWindow } from "../../../../shared/auctions/types.ts";

type Listing = SearchListing;
type SearchResult = CardSearchResponse;
function fieldsFor(criteria: CardSearchRequest): SearchInput {
    return { ...initial, ...criteria, number: criteria.number ?? "", set: criteria.set ?? "", grade: criteria.grade || initial.grade,
        minPrice: criteria.minPrice == null ? "" : String(criteria.minPrice), maxPrice: criteria.maxPrice == null ? "" : String(criteria.maxPrice) } as SearchInput;
}
/** The meter after a search: what its AI work cost, in cents below a dollar. */
const searchCostText = (usd: number) => usd < 1 ? `${(usd * 100).toFixed(1)}¢` : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(usd);
const money = (value: number | null) => value === null ? "Not quoted" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
const titleFor = (card: { name: string; set: string; number: string }, { edition, finish }: SearchInput, year: number | null | undefined) =>
    cardTitle(card, year, edition !== "any" && (editionLabels[edition] ?? edition), finish !== "any" && (finishLabels[finish as keyof typeof finishLabels] ?? finish));
const time = (value: string) => new Date(value).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const priceRangeLabel = (range: NonNullable<SearchResult["priceRange"]>) => range.minPrice === null ? `Up to ${money(range.maxPrice)}`
    : range.maxPrice === null ? `${money(range.minPrice)} and up` : `${money(range.minPrice)}–${money(range.maxPrice)}`;
function SearchIcon() { return <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.7"><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" /></svg>; }
/** Catalog reference photos are restricted to catalog hosts and the individually verified reference scan. */
function catalogPhoto(value: string | undefined): string | null {
    if (value && (isVerifiedCatalogPhoto(value) || isAppImage(value) || isBackupScan(value))) return value;
    try {
        const url = new URL(value ?? "");
        return url.protocol === "https:" && ["images.pkmnprices.com", "assets.tcgdex.net"].includes(url.hostname) && !url.username && !url.password && !url.port && !url.search && !url.hash ? url.href : null;
    } catch { return null; }
}
function catalogArtwork(card: CatalogChoice, edition: string, finish: string) {
    const sources = catalogPhotosForEdition(card, edition, finish).map(catalogPhoto).filter((url): url is string => Boolean(url))
        .flatMap(scanSources);
    const printing = { catalogId: card.catalogId, name: card.name, set: card.set, number: card.number || null,
        edition: referenceEdition(card.set, edition, card.edition) ?? null,
        finish: finish === "any" ? (card.finishes.length === 1 ? card.finishes[0]! : null) : finish };
    return { printing, sources };
}
function CatalogArtwork({ card, edition, finish, pulled = false }: { card: CatalogChoice; edition: string; finish: string; pulled?: boolean }) {
    const { printing, sources } = catalogArtwork(card, edition, finish);
    const { src: image, onError } = useStockPhoto(printing, "find", sources);
    // For a set with several editions, a chosen one only ever gets photos checked to show it. Any edition is pictured as Unlimited when we can.
    const shown = image && (isVerifiedCatalogPhoto(image) ? "unlimited" : image === card.image ? card.imageEdition : image === card.fallbackImage ? card.fallbackImageEdition : undefined);
    const confirmed = isOneEditionSet(card.set) || isTwoEditionSet(card.set) && Boolean(edition !== "any" || card.edition || shown === "unlimited");
    const caption = confirmed ? "Catalog photo" : shown ? `Catalog photo of the ${editionLabels[shown]} card` : "Catalog photo. Edition may vary.";
    return <figure className={`${styles.referenceArtwork} ${pulled ? styles.pulled : ""}`}>
        {pulled && <span className={styles.sparks} aria-hidden="true">{Array.from({ length: 12 }, (_, index) => <i key={index} style={{ "--k": index } as CSSProperties} />)}</span>}
        <div>{image ? <img key={image} src={image} width="245" height="337" alt={`${card.name}, ${card.set} ${card.number} — catalog reference`} decoding="async" referrerPolicy="no-referrer" onError={onError} />
            : <span className={styles.cardTile} aria-label={`${card.name}, ${card.set} ${card.number}`}><strong>{card.name}</strong><small>{card.set}</small><small className={styles.number}>{card.number}</small></span>}</div>
        {/* Pictures the app serves itself carry no label. */}
        {image && !isAppImage(image) && <figcaption>{caption}</figcaption>}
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
    /** The quiet balance line under the search button. */
    hint: string | null;
}

/** A past search to run again: every detail as it was asked, and the auction window when it was for auctions. */
export interface SearchStart { criteria: CardSearchRequest; auctionHours?: number; /** Only fill the box: its words have to change first. */ hold?: true }

export function CardSearch({ active = true, onShippingSettings, gate, startQuery, start, onStartTaken, recent = favorites => favorites }: { active?: boolean; /** Called as `start` or `startQuery` is sent, so it is never given again. */ onStartTaken?: () => void; start?: SearchStart; /** What the start screen shows in place of the favorites, given them to fall back on. */ recent?: (favorites: ReactNode) => ReactNode; onShippingSettings: () => void; gate?: SearchGate; /** A search asked for by another page (Movers' "Find deals now") or before signing in: filled in and run once. */ startQuery?: string }) {
    const [scanner] = useState(canScanCards);
    const [largeScan, setLargeScan] = useState(false);
    const [scanSlot, setScanSlot] = useState<HTMLDivElement | null>(null);
    const [fromScan, setFromScan] = useState(false);
    const [form, setForm] = useState(initial);
    const [openOption, setOpenOption] = useState<ChoiceKind | null>(null);
    const lastOption = useRef<ChoiceKind>("condition");
    if (openOption) lastOption.current = openOption;
    const shownOption = openOption ?? lastOption.current;
    const closeOption = () => {
        searchForm.current?.querySelector<HTMLButtonElement>('[aria-controls="search-option-panel"][aria-expanded="true"]')?.focus();
        setOpenOption(null);
    };
    const focusOption = (key: ChoiceKind) => { setOpenOption(key); requestAnimationFrame(() => {
        // The choice in effect, the innermost one where a grading company also has a grade.
        const panel = searchForm.current?.querySelector(`[data-option="${key}"]`);
        ([...panel?.querySelectorAll<HTMLElement>('[aria-pressed="true"]') ?? []].at(-1) ?? panel?.querySelector<HTMLElement>("input, button"))?.focus();
    }); };
    const openChoices = (kind: ChoiceKind, byKeyboard: boolean) => {
        engage();
        if (openOption === kind) setOpenOption(null);
        else if (byKeyboard) focusOption(kind);
        else setOpenOption(kind);
    };
    // "Add a detail" offers every detail, even one this card isn't likely to need.
    const [everyPrompt, setEveryPrompt] = useState(false);
    // On a phone the heading gives its room to the search once the box is in use, until the box is empty again.
    const [engaged, setEngaged] = useState(false);
    const engage = () => { if (window.matchMedia("(max-width: 40rem)").matches) setEngaged(true); };
    const [busy, setBusy] = useState(false);
    const [phase, setPhase] = useState<"understanding" | "searching" | "reviewing" | "refreshing" | "assessing" | "comparing">("searching");
    const [choicesOpen, setChoicesOpen] = useState(true);
    // Set when the user picks another printing from "Not this card?", so the swap gets its flip.
    const [pulledCard, setPulledCard] = useState<string | null>(null);
    const [selectedCatalogId, setSelectedCatalogId] = useState<string | null>(null);
    const confirmedArtwork = useRef<string | null>(null);
    // Buy now (Find's search) or Auctions ending soon (server/auctions). The ref lets a click switch and search at once.
    const [listingType, setListingType] = useState<ListingType>("buy-now");
    const listingTypeNow = useRef<ListingType>("buy-now");
    const auctions = useAuctionRun();
    // Outlives an edit, which clears the auctions themselves.
    const auctionWindow = useRef<AuctionWindow>(10);
    const showAuctionWindow = (windowHours: AuctionWindow) => { auctionWindow.current = windowHours; void auctions.start({ ...auctions.state.request!, windowHours, preparationId: undefined }); };
    const [valueOpen, setValueOpen] = useState(false);
    /** The best pick when the price lookup was opened, so a later pick doesn't change the price being read. */
    const [valuedPick, setValuedPick] = useState<PickedPrinting | null>(null);
    const [favoriteValue, setFavoriteValue] = useState<Favorite | null>(null);
    // The price lookup opens in the page: in place of the card's box, or under the favorites.
    const phone = usePhone();
    const valueLink = useRef<HTMLButtonElement>(null);
    const favoriteLink = useRef<HTMLElement>(null);
    // Listings queued for confirming, and the latest seller photos being checked, for the searching panel.
    const [plannedChecks, setPlannedChecks] = useState(0);
    /** Copies the server left alone because they could no longer change the picks. */
    const [skipped, setSkipped] = useState({ looks: 0, checks: 0 });
    const [checkedPhotos, setCheckedPhotos] = useState<CheckedPhoto[]>([]);
    const [completion, setCompletion] = useState<WorkflowStatus | null>(null);
    const [canContinue, setCanContinue] = useState(true);
    const [searchBuild, setSearchBuild] = useState<string>();
    const [searchCost, setSearchCost] = useState<{ costUsd: number; ebayCalls: number | null } | null>(null);
    const [revealId, setRevealId] = useState<string | null>(null);
    // The listing opened from Cards to beat: over the page on a phone, on the page everywhere else.
    const [openId, setOpenId] = useState<string | null>(null);
    // A copy that is in the list opens there. The number tells one press from the next.
    const [openInList, setOpenInList] = useState<{ id: string; request: number } | null>(null);
    const openedFrom = useRef<HTMLElement | null>(null);
    const wasBusy = useRef(false);
    /** When this page started the search on it, and how long that took. A search picked up again has no start here. */
    const [startedAt, setStartedAt] = useState<number | null>(null), [tookMs, setTookMs] = useState<number | null>(null), started = useRef<number | null>(null);
    const startClock = (at: number | null) => { started.current = at; setStartedAt(at); setTookMs(null); };
    const [autoReviewNote, setAutoReviewNote] = useState("");
    const statusPanel = useRef<HTMLDivElement>(null), results = useRef<HTMLDivElement>(null);
    /** The part that is pinned to the top: on a phone, only the panel inside. */
    const progressPanel = () => statusPanel.current?.querySelector<HTMLElement>("[data-follows]") ?? statusPanel.current;
    const [plan, setPlan] = useState<PickerPlan | null>(null);
    const [limitNote, setLimitNote] = useState("");
    const [result, setResult] = useState<SearchResult | null>(null);
    const [error, setError] = useState("");
    const [interruptedId, setInterruptedId] = useState<string | null>(null);
    const [resumeId, setResumeId] = useState(pendingSearch);
    const [searchStopped, setSearchStopped] = useState(false);
    /** Undefined until the saved one has been read. */
    const [zip, setZip] = useState<string | null>();
    const [shippingError, setShippingError] = useState(false);
    // Nobody has to enter a ZIP to search: a starting one is used, with a line asking for theirs.
    const [zipIsDefault, setZipIsDefault] = useState(false);
    const [zipPrompt, setZipPrompt] = useState(false);
    const zipButton = useRef<HTMLButtonElement>(null);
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
    /** A graded search's recent sales: undefined until they arrive, null when there are none to show. */
    const [recentSales, setRecentSales] = useState<{ sales: RecentSales | null; source?: SalesSource }>();
    const chatRequests = useRef(new Map<string, AbortController>());
    const [galleryStates, setGalleryStates] = useState<GalleryLoadStates>({});
    const galleryRequests = useRef(new Map<string, AbortController>());
    const [resultCriteria, setResultCriteria] = useState<(SearchInput & { year: number }) | null>(null);
    const controller = useRef<AbortController | null>(null);
    const [stopTrouble, setStopTrouble] = useState(false);
    const searchField = useRef<HTMLTextAreaElement>(null);
    const searchForm = useRef<HTMLFormElement>(null);
    const optionPanel = useRef<HTMLDivElement>(null);
    // Back closes the open choices first, then the details "Add a detail" brought in.
    useBack(openOption !== null || everyPrompt, () => openOption ? closeOption() : setEveryPrompt(false), optionPanel);
    useEffect(() => {
        if (!openOption || !window.matchMedia("(max-width: 40rem)").matches) return;
        // Reveal only as much as needed. A touch should not focus a price
        // or printing field and summon the keyboard before it is chosen.
        optionPanel.current?.scrollIntoView({ block: "nearest",
            behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
    }, [openOption]);
    const searchBar = useRef<HTMLDivElement>(null);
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
    // A condition or grade picked from the choices stays with the collector for the next card; one that was typed doesn't.
    const picked = useRef<string | null>(null);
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
    useEffect(() => () => { chatRequests.current.forEach(request => request.abort()); }, []);
    // A search asked for elsewhere: fill it in and run it once.
    const resumed = useRef(false);
    const openOne = useRef<OpenListing | null>(null), chats = useRef<Chats>(new Map());
    const [filledIn, setFilledIn] = useState<"send" | "hold" | null>(null);
    useEffect(() => {
        const query = start?.criteria.name || startQuery;
        if (!query || gate?.signedOut || resumed.current) return;
        resumed.current = true;
        confirmedArtwork.current = null;
        if (start) {
            const { criteria, auctionHours } = start, { year, ...details } = criteria, fields = fieldsFor(details);
            // Without a set or number, the year is what tells one printing from another.
            setForm({ ...fields, name: year && !fields.set && !fields.number ? `${year} ${query}` : query });
            // Asked for last time, so nothing read from the name may change them.
            for (const key of Object.keys(initial) as (keyof SearchInput)[]) if (key !== "name" && fields[key] !== initial[key]) changedAfterText.current.add(key);
            if (auctionHours) { chooseListingType("auction"); auctionWindow.current = auctionHours; }
        } else setForm(previous => ({ ...previous, name: query }));
        setFilledIn(start?.hold ? "hold" : "send");
    }, [start, startQuery, gate?.signedOut]);
    // Set together with the words, so they are in the box by now. A frame could come before them, and the browser quietly refuses to send an empty box.
    useEffect(() => {
        if (!filledIn) return;
        setFilledIn(null);
        onStartTaken?.();
        if (filledIn === "hold") searchField.current?.focus(); else searchForm.current?.requestSubmit();
    }, [filledIn]);
    useEffect(() => {
        let active = true;
        let shippingSequence = 0;
        const shipping = new AbortController();
        // A signed-out visitor has no delivery settings to read yet.
        if (gate?.signedOut) return () => { active = false; shipping.abort(); };
        function acceptZip({ zip: value, isDefault }: ShippingZip) {
            if (knownZip.current !== undefined && knownZip.current !== value) {
                controller.current?.abort(); seq.current++; setBusy(false); setDestinationChanged(true);
                clearReviews();
            }
            knownZip.current = value; setZip(value); setZipIsDefault(!!isDefault); setShippingError(false);
        }
        async function loadZip() {
            const revision = ++shippingSequence;
            try {
                const value = await fetchShippingDestination(shipping.signal);
                if (!active || revision !== shippingSequence) return;
                acceptZip(value);
            } catch { if (active && revision === shippingSequence) setShippingError(true); }
        }
        const saved = (event: Event) => {
            const destination = (event as CustomEvent<{ zip: string }>).detail?.zip;
            if (event.type === SHIPPING_DESTINATION_SAVED && validShippingZip(destination)) {
                shippingSequence++; acceptZip({ zip: destination });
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
    // Before a search the box is the request itself, and its words are the details. Afterwards the form holds them and the box names the card.
    const typing = boxText === form.name && !selectedCard;
    const words = readSearchWords(boxText);
    const wordValues = fieldsFromWords(wordFields(words));
    const shown: SearchInput = typing ? { ...form, ...wordValues } : form;
    // A set the reader doesn't know by name still lights up once the catalog has matched it.
    for (const [value, field] of [[form.set, "set"], [form.number, "number"]] as const) {
        const start = value && !typing ? boxText.indexOf(value, 1) : -1;
        if (start > 0 && !words.some(word => start < word.end && start + value.length > word.start)) words.push({ kind: "printing", start, end: start + value.length, fields: { [field]: value } });
    }
    words.sort((a, b) => a.start - b.start);
    const written = (kind: ChoiceKind) => words.some(word => word.kind === kind);
    const budgetError = shown.minPrice !== "" && shown.maxPrice !== "" && Number(shown.minPrice) > Number(shown.maxPrice)
        ? "The lower price has to come first." : "";
    const searchedName = selectedCard?.name ?? (typing ? cardName(boxText) : form.name);
    const cardSets = useCardSets(gate?.signedOut || !boxText ? "" : searchedName, openOption === "printing");
    // The set fills itself in once the words fit only one. Choosing "Any set" for those words keeps it open.
    const writtenYear = Number(/\b(?:19|20)\d\d\b/.exec(typing ? withWords(boxText, "printing", "") : "")?.[0]) || undefined;
    const [keptOpen, setKeptOpen] = useState("");
    const fillFor = JSON.stringify([searchedName, writtenYear, shown.number]);
    const filledSet = !selectedCard && !shown.set && keptOpen !== fillFor ? onlySet(cardSets.picks, { year: writtenYear, number: shown.number }) : "";
    const wantedCard = selectedCard ?? { name: cardName(boxText), set: shown.set || filledSet, number: shown.number };
    // Choices that show the card may look further for its picture. Typing, prices and wear never do.
    const showsCard = openOption === "edition" || openOption === "finish" || openOption === "condition" && shown.grader !== "raw";
    const peek = useCardPeek(gate?.signedOut || !boxText ? null : { name: wantedCard.name, set: wantedCard.set, number: wantedCard.number }, showsCard);
    // A name still being typed is finished with real cards; a whole one has its details to offer instead.
    const finish = useSuggesting();
    const suggestions = useSuggestions(finish.typing && typing && !words.length ? boxText.trim() : "", gate?.signedOut).filter(item => item.kind === "card" && item.value.toLowerCase() !== boxText.trim().toLowerCase());
    // Only the start screen, with nothing typed, chosen, found or running, may be loaded again after an update.
    const unfiltered = JSON.stringify({ ...form, name: "" }) === JSON.stringify(initial);
    useHold("find", Boolean(form.name || !unfiltered || busy || result || plan || submitted || resumeId || interruptedId || openOption || zipPrompt || valueOpen || favoriteValue
        || listingType !== "buy-now" || auctions.state.status !== "idle"));
    /** What the box asks, when that is all there is to ask: the updated page can then run this very search. */
    const wholeRequest = (): SearchStart | null => typing && unfiltered && !originalIntent.current && !busy && keptOpen !== fillFor
        ? { criteria: { ...form, name: form.name.trim(), set: filledSet, year: 0 } as unknown as CardSearchRequest, auctionHours: listingType === "auction" ? auctionWindow.current : undefined } : null;
    const suggesting = !openOption && !busy && suggestions.length > 0 && !cardSets.picks.some(pick => pick.exact);
    function suggest({ value }: Suggestion) { finish.stop(); update("name", value); searchField.current?.focus(); }
    /** The page forgets the search it was showing. One still running would go on spending unseen, so it is stopped. */
    function clearReviews() {
        const running = askedSearch();
        if (running) void stopSearch(running);
        // Auctions found for the last card, filters or ZIP never stay under changed ones, and neither does its error.
        auctions.reset(); setError(""); setOpenId(null); setOpenInList(null); setValueOpen(false); setFavoriteValue(null);
        setSearchCost(null); setSearchBuild(undefined);
        rememberSearch(null); setResumeId(null);
        chatRequests.current.forEach(request => request.abort()); chatRequests.current.clear(); chats.current = new Map(); setDealEvaluation(null); setRecentSales(undefined);
        setReviewBusyIds([]); setReviewStates({}); setResultCriteria(null); workflow.current = null; setPrintingGroups([]);
        galleryRequests.current.forEach(request => request.abort()); galleryRequests.current.clear(); setGalleryStates({});
    }
    function update(key: keyof SearchInput, value: string) {
        if (["name", "set", "number", "finish", "edition"].includes(key) && form[key] !== value) {
            confirmedArtwork.current = plan && selectedCard && (key === "finish" || key === "edition")
                ? afterArtworkFilterEdit(plan, selectedCard, form, { ...form, [key]: value }, confirmedArtwork.current)
                : null;
            if (plan?.requiresArtworkConfirmation && !confirmedArtwork.current) { setSelectedCatalogId(null); setChoicesOpen(true); }
        }
        if (key === "name") setFromScan(false);
        clearReviews();
        const cleared: Partial<SearchInput> = {};
        if (key === "name") {
            originalIntent.current = null;
            changedAfterText.current.clear();
            // The first edit of a shown title starts from the card it names.
            if (boxText !== form.name) titleParts.current = selectedCard ?? form;
            // One home for each detail: typing a word replaces the same detail held beside the box, and deleting the word clears it.
            for (const word of [...words, ...readSearchWords(value)]) if (word.kind !== "printing") for (const field of kindFields[word.kind]) { manualFields.current.delete(field); cleared[field] = initial[field]; }
            setBoxWords(null);
        } else changedAfterText.current.add(key);
        if (busy) { controller.current?.abort(); seq.current++; setBusy(false); }
        manualFields.current.add(key);
        if (["name", "number", "set"].includes(key)) { setPlan(null); setSelectedCatalogId(null); setChoicesOpen(true); }
        const kept = splitTitle(value, titleParts.current);
        setForm(previous => {
            const next = { ...previous, ...cleared, [key]: value };
            // A new name also replaces an unsubmitted favorite's automatic printing.
            if (key === "name") for (const field of ["number", "set", "finish", "edition", "grader", "grade", "condition"] as const) {
                if (!manualFields.current.has(field)) next[field] = field === "set" || field === "number" ? kept[field] : initial[field];
            }
            return next;
        });
    }
    /** A choice made below the box. While the box is the request it becomes a word there, so one line always says it all;
     * once a card is matched, or its set and number are held beside the box, the detail is held beside it too. */
    function choose(kind: keyof typeof kindFields, changes: Partial<SearchInput>, typed = false, from = boxText) {
        const next = { ...shown, ...changes };
        let value = wordsFor(kind, next);
        const beside = [form.set, form.number].some(part => part && !form.name.includes(part)) || kindFields[kind].some(field => form[field] !== initial[field]);
        const text = withWords(from, kind, value);
        if (kind === "printing" && value) {
            // A set the box can't read back, like one with a number in its name, is held beside it instead.
            const read = wordFields(readSearchWords(text));
            if ((read.set ?? "") !== next.set || (read.number ?? "") !== next.number) value = "";
        }
        if (kind === "condition") picked.current = choiceText(kind, next) || null;
        if (typing && !typed && value && text.length <= 240 && (written(kind) || form.name.trim() && !beside)) { update("name", text); return; }
        if (typing && (written(kind) || from !== boxText)) update("name", withWords(from, kind, ""));
        else if (!typing && boxWords && "text" in boxWords && written(kind) && kind !== "printing") setBoxWords({ ...boxWords, text });
        for (const field of kindFields[kind]) if (field in changes || form[field] !== next[field]) update(field, next[field]);
    }
    /** A set picked by its picture. The card in the picture is the one searched, so its name and year come along. */
    function chooseSet({ set, number, pick }: ChosenSet) {
        setKeptOpen(set ? "" : fillFor);
        // A number already given stays when that card is in the set.
        const kept = number ?? (!pick || pick.cards.some(card => compareCardNumbers(card.number, shown.number) === true) ? shown.number : "");
        const renamed = pick && !pick.exact ? pick.name : "";
        let from = boxText;
        if (pick && typing) {
            if (writtenYear && writtenYear !== pick.year) from = from.replace(new RegExp(`\\b${writtenYear}\\b\\s*`), "").trim();
            const at = renamed ? from.toLowerCase().indexOf(searchedName.toLowerCase()) : -1;
            if (at >= 0) from = from.slice(0, at) + renamed + from.slice(at + searchedName.length);
        }
        choose("printing", { set, number: kept }, false, from);
        // After a search the form already holds every detail, so the next one starts from it and not from the old words.
        if (pick && !typing) {
            if (renamed || !(plan?.artworkInput || plan?.requiresArtworkConfirmation)) originalIntent.current = null;
            if (renamed) setForm(previous => ({ ...previous, name: renamed }));
        }
        closeOption();
    }
    function fillFromCard(card: Favorite | PrintingOption, target?: ValueTarget | null) {
        confirmedArtwork.current = null;
        const scan = "catalogId" in card ? card : null;
        setFromScan(!!scan);
        if (scan) setLargeScan(true);
        const { name, number, set, finish: cardFinish } = card;
        finish.stop();
        clearReviews();
        setPlan(null);
        setSelectedCatalogId(null);
        setOpenOption(null);
        setBoxWords(null); titleParts.current = { set: "", number: "" };
        originalIntent.current = null;
        changedAfterText.current.clear();
        // Favorites keep the collector's filters. A scan can still close over
        // the old form while its reset is taking effect, so use fresh defaults.
        const { minPrice, maxPrice, grader, grade, condition } = scan ? initial : shown;
        const kept = !scan && picked.current === choiceText("condition", shown);
        manualFields.current = new Set((["minPrice", "maxPrice", ...(kept ? grader === "raw" ? ["condition"] as const : ["grader", "grade"] as const : [])] as const).filter(field => !scan && (shown[field] !== initial[field] || field === "grade")));
        const edition = scan?.firstEdition ? "first-edition" : scan?.edition ?? "any";
        const slab = scan && scannedGrade(target);
        setForm({ ...initial, name, number, set, finish: cardFinish, edition, minPrice, maxPrice, ...(kept && { grader, grade, condition }), ...slab });
        if (slab) {
            changedAfterText.current.add("grader");
            changedAfterText.current.add("grade");
        }
        if (scan) {
            setBoxWords({ name, set, number, year: undefined });
            for (const key of ["number", "set", "finish", "edition"] as const) if (key !== "edition" || edition !== "any") changedAfterText.current.add(key);
            searchBar.current?.querySelector<HTMLButtonElement>("button[type=submit]")?.focus({ preventScroll: true });
        } else searchField.current?.focus();
    }
    function choiceConflict(card: CatalogChoice) {
        return plan?.requiresArtworkConfirmation ? artworkConflict(card, form) : null;
    }
    function chooseCard(card: CatalogChoice, pickedFinish?: CatalogChoice["finishes"][number]) {
        if (!plan || choiceConflict(card)) return;
        const keepFinish = manualFields.current.has("finish") || (plan.requiresReview && form.finish !== "any");
        const next = { ...form, name: card.name, set: card.set, number: card.number,
            edition: form.edition === "any" && card.edition ? card.edition : form.edition,
            finish: pickedFinish ?? (keepFinish ? form.finish : card.finishes.length === 1 ? card.finishes[0]! : "any") };
        let confirmation: string | null = null;
        if (plan.requiresArtworkConfirmation) {
            if (pickedFinish) {
                if (card.catalogId !== selectedCatalogId) return;
                confirmation = afterArtworkFilterEdit(plan, card, form, next, confirmedArtwork.current);
                if (!confirmation) return;
            } else confirmation = artworkKey(plan, card, next);
        }
        if (pickedFinish) manualFields.current.add("finish");
        const needsFinish = next.finish === "any" && card.finishes.length !== 1 && !manualFields.current.has("finish");
        const selectedPlan = planForPick(plan, { ...plan.criteria, name: next.name, set: next.set, number: next.number,
            finish: next.finish as CardSearchRequest["finish"], edition: next.edition as CardSearchRequest["edition"] }, needsFinish);
        originalIntent.current = intentForPlan(plan, next.name);
        confirmedArtwork.current = confirmation;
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
        // The same search is still running and only its connection was lost: show that one instead of paying for it twice.
        if (!selection && askedSearch()?.searchId && submitted === JSON.stringify(form)) { await (canReattach ? continueWorkflow() : resumeSearch()); return; }
        const shownWords = boxText.trim();
        if (budgetError) { focusOption("price"); return; }
        if (searchForm.current && !searchForm.current.reportValidity()) return;
        if (gate?.signedOut) { gate.onSignInNeeded(input.name.trim()); return; }
        const whole = selection ? null : wholeRequest();
        if (whole && searchOnUpdatedPage(whole, "find")) return;
        clearReviews(); setCompletion(null); setCanContinue(true); setPlannedChecks(0); setSkipped({ looks: 0, checks: 0 }); setCheckedPhotos([]); setAutoReviewNote("");
        if (selectedCatalogId || (plan?.choices.length === 1 && !plan.requiresArtworkConfirmation)) setChoicesOpen(false);
        controller.current?.abort();
        const request = new AbortController(); controller.current = request;
        const turn = nextTurn();
        noteAsked({ turn, card: input.name.trim() });
        let accepted = false, interrupted = false;
        const current = ++seq.current;
        closeKeyboard();
        startClock(Date.now());
        setBusy(true); setError(""); setLimitNote(""); setSearchStopped(false); setResult(null); setDestinationChanged(false); setCandidatesOpen(false); setShownCandidates(6);
        let body = { ...input, year: selection?.plan.year ?? 0, name: input.name.trim(), number: input.number.trim(), set: input.set.trim() };
        let preparationId = selection?.plan.preparationId;
        let catalogId = selection ? selection.catalogId ?? selectedCatalogId : null;
        let scanChoice = selection?.plan.choices.find(card => card.catalogId === catalogId);
        setSubmitted(JSON.stringify(input));
        // Bring the progress into view. A search that is already over has none, and someone already scrolling down is not pulled back: the page stays put.
        const from = window.scrollY;
        requestAnimationFrame(() => { if (statusPanel.current?.dataset.state === "running" && window.scrollY <= from) progressPanel()?.scrollIntoView({ block: "nearest", behavior: "auto" }); });
        try {
            // Every submitted search is interpreted by AI, including repeated
            // names and manually completed fields. A catalog selection only
            // continues the already-interpreted search that opened its picker.
            if (!selection) {
                setPhase("understanding");
                const defaults: Partial<SearchInput> = {}, overrides: Partial<SearchInput> = {};
                for (const key of Object.keys(initial) as (keyof SearchInput)[]) {
                    if (key === "name" || key === "grade" && body.grader === "raw") continue;
                    if (changedAfterText.current.has(key)) overrides[key] = body[key];
                    else if (manualFields.current.has(key) || key === "grade" || body[key] !== initial[key]) defaults[key] = body[key];
                }
                if (filledSet) { defaults.set = filledSet; delete overrides.set; }
                const requestText = originalIntent.current ? interpretationText(originalIntent.current, body.name) : splitTitle(body.name, titleParts.current).rest;
                const understood = await fetch("/api/card-search/interpret", { method: "POST", headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" },
                    body: JSON.stringify({ page: await thisPage(), turn, input: requestText, defaults, overrides }), signal: request.signal });
                const response: SearchPlan & { error?: string } = await understood.json();
                if (understood.status === 402 && current === seq.current && !request.signal.aborted) {
                    setLimitNote(response.error || "No searches are available right now.");
                    return;
                }
                if (!understood.ok) throw new Error(response.error || "Could not understand this card description. Your search details are preserved; try again.");
                if (current !== seq.current || request.signal.aborted) return;
                if (fromScan && !response.choices.length) {
                    throw new Error(response.catalogStatus === "unavailable"
                        ? "The catalog is unavailable. Try again later to confirm this scan."
                        : "We couldn’t confirm this scan. Check the set and full card number, then edit the search or scan again.");
                }
                const prepared = reviewOnRetry(plan, requestText, response);
                preparationId = prepared.preparationId;
                originalIntent.current = intentForPlan(prepared);
                const next = fieldsFor(prepared.criteria);
                setForm(next); setSubmitted(JSON.stringify(next));
                setBoxWords({ text: shownWords, name: next.name, set: next.set, number: next.number });
                let keptPick = false;
                if (!prepared.requiresArtworkConfirmation) confirmedArtwork.current = null;
                if (prepared.catalogStatus !== "skipped" || prepared.requiresReview) {
                    setPlan(prepared);
                    const { card, keptPick: retained } = selectionForPlan(prepared, next, selectedCatalogId,
                        confirmedArtwork.current, manualFields.current.has("finish"));
                    keptPick = retained;
                    if (!card) confirmedArtwork.current = null;
                    setChoicesOpen(prepared.requiresReview && !card);
                    setSelectedCatalogId(card?.catalogId ?? null);
                    catalogId = card?.catalogId ?? null;
                    scanChoice = card;
                }
                if (prepared.requiresReview && !keptPick) {
                    setOpenOption(null);
                    requestAnimationFrame(() => { planHeading.current?.focus({ preventScroll: true }); planHeading.current?.closest("section")?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "nearest" }); });
                    return;
                }
                setOpenOption(null);
                body = { ...next, year: prepared.year ?? 0 };
            }
            if (fromScan) body.year = scanReleaseYear(scanChoice, body);
            setPhase("searching");
            // Switching printings after retrieval starts needs a new search, not a replay of this permit.
            if (preparationId) setPlan(previous => previous && { ...previous, preparationId: undefined });
            if (listingTypeNow.current === "auction") {
                setResultCriteria({ ...body });
                void auctions.start({ criteria: body as unknown as CardSearchRequest, catalogId, preparationId, windowHours: auctionWindow.current })
                    .finally(() => gate?.onSearchSent());
                return;
            }
            const started = await executeRun("run", { ...body, turn, preparationId }, body as unknown as CardSearchRequest, request, current,
                (_batch, { finish = body.finish }) => {
                    // The server fills in the finish of a card that was printed in only one.
                    if (finish !== body.finish) {
                        confirmedArtwork.current = null;
                        setForm(previous => ({ ...previous, finish }));
                        setSubmitted(previous => JSON.stringify({ ...JSON.parse(previous), finish }));
                    }
                    setResultCriteria({ ...body, finish }); setCandidatesOpen(false);
                }, () => gate?.onSearchSent(), () => { accepted = true; });
            // Out of searches for today is a calm note, not an error.
            if (started.kind === "refused") { if (current === seq.current) setLimitNote(started.message); return; }
            // Move focus when the completed results render. A later frame can
            // otherwise take focus back after the user starts editing again.
            if (current === seq.current) setCompletedRunToFocus(current);
        } catch (cause) {
            interrupted = cause instanceof SearchInterrupted;
            if (current === seq.current && !request.signal.aborted) {
                // Cut off before its first listing: it can still be picked up instead of run again.
                if (!workflow.current) setResumeId(pendingSearch());
                setError(cause instanceof Error ? cause.message : "Could not reach the app. Try again.");
            }
        } finally {
            if (current === seq.current) setBusy(false);
            // A page being closed leaves it running, to be found again. One that never got its answer can't be shown, so it mustn't run.
            const own = askedSearch();
            if (own?.turn === turn && !accepted && !(own.sent && request.signal.aborted)) { if (interrupted) void stopSearch(own); else askedIsOver(turn); }
        }
    }
    function cancel() {
        controller.current?.abort();
        const current = ++seq.current, trouble = (value: boolean) => { if (current === seq.current) setStopTrouble(value); };
        setStopTrouble(false);
        const running = askedSearch();
        if (running) void stopSearch(running, () => trouble(true)).then(() => trouble(false));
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
    async function executeRun(route: "run" | "run/continue", body: { turn?: number; searchId?: string; [detail: string]: unknown }, initialCriteria: CardSearchRequest, request: AbortController, current: number,
        onFirstBatch?: (data: SearchResult, criteria: CardSearchRequest) => void, onResponse?: () => void, onAccepted?: () => void) {
        const active = () => current === seq.current && !request.signal.aborted;
        let criteria = initialCriteria, first = true;
        const { turn = nextTurn() } = body, known = (searchId?: string) => noteAsked({ turn, searchId, card: criteria.name || askedSearch()?.card, sent: true });
        known(body.searchId);
        const handlers: SearchRunHandlers = {
            accepted: id => { known(id); onAccepted?.(); },
            preview: evaluation => { if (active()) setDealEvaluation(evaluation); },
            sales: (sales, source) => { if (active()) setRecentSales({ sales, source }); },
            skipped: (looks, checks) => { if (active()) setSkipped({ looks, checks }); },
            batch: (batch, batchCriteria) => { if (active()) {
                known(batch.searchId);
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
                        look: entry.result?.reviewStage === "condition" ? "condition" : "identity", ...verdict, ...entry.otherCard && { filed: true } }];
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
                confirmedArtwork.current = null;
                setSelectedCatalogId(group.card.catalogId); setChoicesOpen(false); setPrintingGroups([]);
                originalIntent.current = { input: originalIntent.current?.input ?? criteria.name, name: group.card.name };
            } },
        };
        setInterruptedId(null);
        const page = await thisPage();
        const result = await streamSearchRun(route, { ...body, page, turn }, handlers, request.signal, onResponse).catch(cause => {
            // Anything but a lost connection is the server's word that it isn't running.
            if (!request.signal.aborted && !(cause instanceof SearchInterrupted && !cause.ended)) askedIsOver(turn);
            if (active() && workflow.current && (cause instanceof SearchInterrupted || pendingSearch() === workflow.current.data.searchId)) {
                setInterruptedId(workflow.current.data.searchId);
                setReviewBusyIds([]);
            }
            throw cause;
        });
        askedIsOver(turn);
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
        if (started.current !== null) setTookMs(Date.now() - started.current);
        setCompletion(outcome.status); setAutoReviewNote(outcome.note); setDealEvaluation(outcome.evaluation);
        const fields = fieldsFor(outcome.criteria);
        setResultCriteria({ ...fields, year: outcome.criteria.year ?? 0 });
        return result;
    }
    /** Reattach to a search after a refresh. A finished run replays; a running one continues.
     * `watchOnly` never starts new checks: when the server no longer has the run, the button to resume it stays.
     * One that had already `finished` here comes back or, if it can't, leaves the start screen as it is. */
    async function resumeSearch(watchOnly = false, finished: string | null = null) {
        const searchId = pendingSearch() ?? finished, asked = askedSearch();
        // Watched under the turn it was asked for with. When the page closed before the answer, that is all there is to find it by.
        const known = watchOnly && asked?.sent && (!searchId || asked.searchId === searchId) ? asked : null;
        if (asked && !asked.sent) askedIsOver(asked.turn);
        if (!searchId && !known || busy) return;
        const current = ++seq.current, request = new AbortController();
        controller.current = request;
        startClock(null);
        setBusy(true); setError(""); setPhase("searching");
        try {
            await executeRun("run/continue", { ...(known && { turn: known.turn }), ...(searchId && { searchId }), ...(watchOnly && { follow: true }) }, { ...initial, year: 0 } as unknown as CardSearchRequest, request, current, (data, criteria) => {
                if (data.shippingDestination !== knownZip.current) { clearReviews(); request.abort(); setError("The delivery ZIP changed. Run a new search for current prices."); return; }
                const fields = fieldsFor(criteria);
                confirmedArtwork.current = null;
                setResumeId(null); setForm(fields); setSubmitted(JSON.stringify(fields));
                if (fields.set && fields.number) setBoxWords({ name: fields.name, set: fields.set, number: fields.number, year: criteria.year });
                setResultCriteria({ ...fields, year: criteria.year ?? 0 });
            });
        } catch (cause) {
            if (current === seq.current && !request.signal.aborted) {
                setResumeId(pendingSearch());
                if (!finished && !(watchOnly && cause instanceof SearchInterrupted && cause.ended)) setError(cause instanceof Error ? cause.message : "This search could not resume.");
            }
        } finally { if (current === seq.current) setBusy(false); }
    }
    // A page opened again during a search, or soon after it finished, picks it up by itself, unless it was opened to run another.
    const pickedUp = useRef(false);
    useEffect(finishStops, []);
    useEffect(() => {
        if (pickedUp.current || zip === undefined || gate?.signedOut) return;
        pickedUp.current = true;
        if (!form.name && !busy && !result && !start && !startQuery) void thisPage().then(() => {
            // A duplicated tab has let go of the search it was copied with.
            setResumeId(pendingSearch());
            return resumeSearch(true, pendingSearch() ? null : finishedSearch());
        });
    }, [zip, gate?.signedOut]);
    async function continueWorkflow(selected?: PrintingGroup) {
        const saved = workflow.current;
        if (!saved || busy || destinationChanged) return;
        controller.current?.abort(); const request = new AbortController(); controller.current = request; const current = ++seq.current;
        startClock(null);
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
    function newSearch() { resetSearch(false); }
    function resetSearch(forScan: boolean) {
        finish.stop();
        setFromScan(false);
        auctionWindow.current = 10;
        controller.current?.abort(); controller.current = null;
        const current = ++seq.current;
        clearReviews();
        // Keep a collector's explicit choice across cards. A condition parsed from one query belongs to that card.
        const keepCondition = !forScan && shown.grader === "raw" && shown.condition !== "any" && picked.current === choiceText("condition", shown) ? shown.condition : null;
        if (!keepCondition) picked.current = null;
        setEveryPrompt(false);
        setBoxWords(null); titleParts.current = { set: "", number: "" };
        confirmedArtwork.current = null;
        originalIntent.current = null; manualFields.current.clear(); changedAfterText.current.clear();
        if (keepCondition) manualFields.current.add("condition");
        setForm(keepCondition ? { ...initial, condition: keepCondition } : initial); setPlan(null); setSelectedCatalogId(null);
        setChoicesOpen(true); setOpenOption(null); setResult(null); setSubmitted(""); setBusy(false); setCompletion(null);
        setAutoReviewNote(""); setSearchStopped(false); setDestinationChanged(false);
        setLimitNote("");
        setCandidatesOpen(false); setShownCandidates(6);
        if (forScan) return; // Keep focus on the scanner and the keyboard closed.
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
            // The rest of a seller's photos cost an eBay call, so they wait until the search no longer needs its calls.
            onLoadDetails: busy ? undefined : () => void loadListingDetails(listing), detailsLoading: galleryStates[listing.id]?.loading, detailsError: galleryStates[listing.id]?.error };
    }
    function refineSearch(field: "edition" | "finish") {
        focusOption(field);
    }
    const changed = result && submitted !== JSON.stringify(form);
    const ranked = result ? rankOffers(result, reviewStates, resultCriteria as unknown as CardSearchRequest | null, form.grader !== "raw" || !(busy || searchStopped), dealEvaluation ?? undefined) : null;
    const freshResults = Boolean(resultCriteria) && !changed && !destinationChanged;
    const canReattach = freshResults && interruptedId !== null && result?.searchId === interruptedId;
    const recommendations = freshResults ? ranked?.recommendations ?? [] : [];
    const showingProgressPicks = busy && recommendations.length > 0;
    // An ungraded search shows one copy while it runs: the best one graded so far.
    const earlyBest = showingProgressPicks && form.grader === "raw";
    /** It keeps its place above Cards to beat when the search ends. */
    const pickFirst = form.grader === "raw" && recommendations.length > 0;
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
    useReadingPlace(results, progressPanel, wasBusy.current && (!busy || completion !== null));
    useSearchOrbit(searchBar, busy ? "running" : error ? "error" : completion === "complete" && recommendations.length > 0 ? "done" : "idle", phase);
    const checked = Object.values(reviewStates).flatMap(entry => entry.result ? [entry.result] : []);
    const { matched: matchedCount, assessed: assessedCount } = checkCounts(checked);
    const missingPhotos = checked.filter(review => review.analysisOutcome === "no-usable-photos").length;
    const missingTotals = checked.filter(review => review.identityTriage === "plausible" && review.refreshedTerms?.total == null).length;
    const displayedCompletion = completion;
    // A pick is explained against the whole field only once every copy is checked.
    const pickProvisional = busy || searchStopped || (completion === "partial" && !dealEvaluation?.recommendations.length) || completion === "limited";
    // Cards to beat shows each listing at its delivered total when shipping is quoted, else its listed price; a recommendation's checked total wins.
    const pricedListings: PricedListing[] = (() => {
        if (!result) return [];
        const checked = new Map(recommendations.map(item => [item.listing.id, item.listing.total]));
        return [...result.verified, ...result.candidates].flatMap(listing => {
            const total = checked.get(listing.id) ?? listing.total, price = total ?? listing.price;
            return price != null && price > 0 ? [{ id: listing.id, image: listing.image, price, delivered: total != null }] : [];
        });
    })();
    // A grade typed in the box makes this a graded search on screen before the AI has read it.
    const slab = shown.grader !== "raw" ? { grader: shown.grader, grade: shown.grade } : null;
    const graded = slab !== null;
    const spotCondition = resultCriteria?.condition ?? shown.condition, spotSlab = slab && `${slab.grader} ${slab.grade}`;
    const spots = useMemo(() => searchSpots(spotCondition, spotSlab), [spotCondition, spotSlab]);
    // While it runs, every spot waits for its copy so nothing jumps. Once it is over, only the spots that hold one are shown.
    const endedSpots = busy ? spots : filledSpots(checkedPhotos, pricedListings, spots), endedKey = endedSpots.map(spot => spot.name).join();
    // The box holds verified copies, so a leader's delivery and seller are the ones its offer was checked with.
    // Only slabs have recent sales here; an ungraded search with one spot shows the listing's terms alone.
    const leaderAbout = { salesFor: (id: string) => {
        if (!graded || !freshResults) return null;
        if (!recentSales) return busy ? undefined : null;
        const { source, sales } = recentSales;
        const review = reviewStates[id]?.result, row = ranked?.rows.find(item => item.id === id);
        return source && source.searchId === result?.searchId && source.listingId === id &&
            typeof source.sourceFingerprint === "string" && source.sourceFingerprint.trim() &&
            row?.sourceFingerprint === source.sourceFingerprint && review?.listingId === id &&
            review.sourceFingerprint === source.sourceFingerprint ? sales : null;
    }, terms: (id: string) => {
        const row = ranked?.rows.find(item => item.id === id);
        return row && copyTerms(row, reviewStates[id]?.result?.slabLabel?.holderWarning);
    } };
    const incompleteRaw = !graded && (completion === "partial" || completion === "limited" || searchStopped || Boolean(error));
    const showingStoppedSpots = !busy && freshResults && !displayedCompletion && (canReattach || searchStopped) && checkedPhotos.length > 0 && pricedListings.length > 1;
    const keptBeforeStop = showingStoppedSpots && keptCopies(checkedPhotos, pricedListings, spots).length > 0;
    const comparedForDisplay = ranked?.compared ?? [];
    const explanations = !pickProvisional && recommendations.length ? explainPicks(recommendations, comparedForDisplay, reviewStates, assessedCount) : new Map<string, PickExplanation>();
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
    const setAside = ranked?.rows.filter(item => (reviewStates[item.id]?.result || reviewStates[item.id]?.screened || reviewStates[item.id]?.otherCard) && !checkedCopy(item.id) && !recommendations.some(pick => pick.listing.id === item.id)) ?? [];
    const identifiedCount = Object.values(reviewStates).filter(entry => entry.result || entry.otherCard).length;
    // A copy ruled out by its title or lead photo, or whose check failed, is settled too.
    const settledCount = Object.values(reviewStates).filter(entry => entry.result || entry.otherCard || entry.error && (graded || !entry.screened)).length;
    const work = { planned: Math.max(settledCount, plannedChecks - skipped.looks), identified: settledCount, matched: Math.max(assessedCount, matchedCount - skipped.checks), assessed: assessedCount };
    const stillToCheck = leftToCheck({ ...work, graded, choosing: phase === "refreshing" || phase === "comparing" });
    // A finished search opened every listing that could have won. One cut short may not have reached them all.
    const neverOpened = Math.max(0, plannedChecks - settledCount), notWorthOpening = completion === "complete" ? neverOpened : Math.min(skipped.looks, neverOpened);
    const conditionLabel = !slab ? conditionNames[shown.condition as RawConditionFilter] : `${slab.grader} ${slab.grade}`;
    const editionLabel = editionLabels[form.edition] ?? form.edition;
    const bestPick = freshResults && recommendations[0] ? pickedPrinting(reviewStates[recommendations[0].listing.id]?.result) : null;
    const pickSales = freshResults ? salesLikePick(dealEvaluation?.marketComparisons ?? [], bestPick) : [];
    const match = pickSales[0];
    const estimate = !busy && completion === "complete" && !searchStopped && match &&
        (graded ? match.grader === slab.grader && match.grade === slab.grade : match.grader === "raw")
        ? searchEstimate(pickSales, bestPick) : null;
    const checkedTotal = !busy && completion === "complete" && !searchStopped ? lowestCheckedPick(recommendations, reviewStates) : null;
    const caution = estimate && match ? salesCaution(estimate.salesUsed, match.periodDays,
        estimate.lastSale ? daysBetween(estimate.lastSale, match.checkedAt.slice(0, 10)) : undefined) : null;
    // The value shown is for a copy like the best pick: its condition, and its printing where the search left that open.
    const pricedPick = freshResults ? valuedPick : null;
    const valueEdition = form.edition === "first-edition" || form.edition === "shadowless" || form.edition === "unlimited" ? form.edition : pricedPick?.edition;
    const valueFinish = form.finish !== "any" ? form.finish as "holo" : pricedPick?.finish ?? undefined;
    const valueCard = plan && !choicesOpen && selectedCard?.catalogId.startsWith("pkmnprices-") ? selectedCard : null;
    const selectedArt = selectedCard && catalogArtwork(selectedCard, form.edition, form.finish);
    const known = peek.card ?? selectedCard, knownSet = known?.set || shown.set || filledSet, finishes = known?.finishes ?? [];
    // What is still open and could matter for this card. A detail already chosen always shows.
    const asks = { printing: !shown.set && !shown.number, condition: true, price: true, finish: finishes.length > 1,
        edition: knownSet ? isTwoEditionSet(knownSet) && editionsOf(knownSet).length > 1 : /\b(?:1999|2000|2001|2002|wotc|vintage)\b/i.test(boxText) };
    const prompts = ([["printing", "Set"], ["condition", "Condition"], ["edition", "Edition"], ["finish", "Finish"], ["price", "Price"]] as const).flatMap(([kind, label]): SearchPrompt[] => {
        const value = choiceText(kind, shown) || (["finish", "edition"].includes(kind) && changedAfterText.current.has(kind as "finish") ? `any ${kind}` : "");
        return value || everyPrompt || boxText.trim() && asks[kind] ? [{ kind, label: kind === "printing" && value ? "Printing" : label, value, written: written(kind) }] : [];
    });
    // A set filled in for them shows as its own chip, even when the number that gave it is a word in the box.
    const printing = prompts.findIndex(prompt => prompt.kind === "printing");
    if (filledSet) prompts.splice(Math.max(0, printing), printing < 0 ? 0 : 1, { kind: "printing", label: "Set", value: filledSet, written: false });
    const coverSet = shown.set || filledSet, anyEdition = shown.edition === "any" || !isTwoEditionSet(coverSet);
    // A chosen edition shows only a photo known to be that edition.
    // On a phone the request needs that room, and the card shows under the box once the search starts.
    const covers = phone || busy || result ? [] : anyEdition ? coverImages(cardSets.picks, coverSet, shown.number) : (peek.card?.photos[shown.edition as "unlimited"] ?? []).slice(0, 1);
    // What a listing's card shows, in the results and when it is opened from Cards to beat.
    const copyCard = (listing: Listing) => ({ listing, openOne, chats: chats.current, review: reviewControls(listing), onRefineSearch: refineSearch,
        onAsk: (question: string, history: ListingChatMessage[]) => askAboutListing(listing, question, history),
        chatDisabled: !freshResults || !listingChatReady(listing, reviewStates[listing.id], busy) });
    const askWhen = !freshResults ? "You changed the search. Search again to ask about this copy." : busy ? "You can ask when the search is done." : "This copy's photos weren't checked, so there's nothing to answer from.";
    const pickCard = (index: number) => {
        const { listing, label, reason, alternative } = recommendations[index]!;
        return { ...copyCard(listing), openRequest: openInList?.id === listing.id ? openInList.request : undefined, provisional: pickProvisional, recommendation: label, alternative, whyThisPick: reason, explanation: explanations.get(listing.id), chatDisabledReason: askWhen };
    };
    const otherCard = (listing: Listing) => ({ ...copyCard(listing), discovery: result?.mode === "discovery", recommendation: null, chatDisabledReason: askWhen });
    const openPick = recommendations.findIndex(item => item.listing.id === openId);
    const openListing = result && [...result.verified, ...result.candidates].find(item => item.id === openId);
    const openCard = openPick >= 0 ? pickCard(openPick) : openListing ? otherCard(openListing) : null;
    const openInPlace = !phone && openPick >= 0;
    const openListed = (id: string) => setOpenInList(previous => ({ id, request: (previous?.request ?? 0) + 1 }));
    const openCopy = (id: string) => {
        openedFrom.current = document.activeElement as HTMLElement | null;
        if (!phone && recommendations.some(item => item.listing.id === id)) { setOpenId(null); openListed(id); }
        else setOpenId(id);
    };
    // A copy that joins the list while it is open moves to its place there.
    useEffect(() => { if (openInPlace && openId) { openListed(openId); setOpenId(null); } }, [openInPlace, openId]);
    const closeListing = () => setOpenId(null);
    const closeOnPage = (forAnother = false) => { closeListing(); if (forAnother) return; openedFrom.current?.focus({ preventScroll: true }); openedFrom.current?.scrollIntoView({ block: "nearest" }); };
    // The progress panel is pinned to the top during a search, so a listing opens below it.
    const listingTop = busy ? { "--listing-top": `${(progressPanel()?.offsetHeight ?? 0) + 24}px` } as CSSProperties : undefined;
    const showSummary = !busy && Boolean(result && displayedCompletion && freshResults);
    const photoChecked = Object.values(reviewStates).filter(entry => entry.result?.photos.length).length;
    // Once a search starts the heading folds away, so the search box and progress sit at the top at every width.
    const intro = useRef<HTMLDivElement>(null);
    useHeldPlace(intro);
    const folded = busy || Boolean(result) || engaged && Boolean(boxText || openOption || document.activeElement === searchField.current);
    // Progress sits above the results; a finished summary comes after them in the page (beside them on wide screens).
    const statusBlock = <>
        <div ref={statusPanel} data-state={busy ? "running" : displayedCompletion ?? undefined} className={busy ? styles.progressShell : styles.completionPanel} {...(!busy && { role: "status", "aria-live": "polite", "aria-atomic": true })}>
            {busy ? <SearchProgress graded={graded} stage={phase} found={result?.searched ?? 0} {...work}
                photos={checkedPhotos} listings={pricedListings} spots={spots} hasPicks={showingProgressPicks} startedAt={startedAt} onStop={cancel} onOpen={openCopy} />
                : result && displayedCompletion && freshResults ? <>
                    <div className={styles.summaryCard}>
                        {selectedArt && <StockPhoto {...selectedArt} where="find" alt="" />}
                        <div><strong>{selectedCard?.name ?? result.query}</strong>{selectedCard && <span>{[selectedCard.set, selectedCard.number, form.finish !== "any" && finishLabels[form.finish as keyof typeof finishLabels]].filter(Boolean).join(" · ")}</span>}</div>
                    </div>
                    <div className={styles.summaryStages} data-done={displayedCompletion === "complete" || displayedCompletion === "partial" || undefined} data-success={displayedCompletion === "complete" && recommendations[0]?.listing.total != null || undefined} aria-hidden="true"><i /><i /><i /><i /><i /></div>
                    <div className={styles.summaryText}>
                        <strong>{displayedCompletion === "complete" ? "Deal comparison complete" : displayedCompletion === "limited" ? "Search finished with partial results" : displayedCompletion === "needs-selection" ? "Choose a version to continue" : displayedCompletion === "partial" ? recommendations.length ? "Search finished" : "No recommendation from this search" : displayedCompletion === "no-listings" ? "No listings found" : "No recommendation from this search"}</strong>
                        {displayedCompletion === "complete" && recommendations[0]?.listing.total != null && <p className={styles.summaryBest}>Best pick {money(recommendations[0].listing.total)} with shipping</p>}
                        <p>{result.searched.toLocaleString("en-US")} listings read{tookMs !== null && ` in ${tookText(tookMs)}`}. {photoChecked.toLocaleString("en-US")} checked in the seller photos.{recommendations.length > 0 && notWorthOpening > 0 && ` ${notWorthOpening.toLocaleString("en-US")} left unopened: their price, delivery or title couldn’t beat these copies.`}</p>
                    </div>
                    {gate?.admin && <div className={styles.summaryAdmin}><span>Search details <em>Admin only</em></span>
                        <p>{result.detailChecks} detail checks{searchCost !== null && ` · ${searchCostText(searchCost.costUsd)}${searchCost.ebayCalls !== null ? ` · ${searchCost.ebayCalls.toLocaleString("en-US")} eBay ${searchCost.ebayCalls === 1 ? "call" : "calls"}` : ""}`}{searchBuild && ` · Build ${searchBuild}`}</p></div>}
                    <div className={styles.summaryActions}>
                        <button type="button" className={styles.quietButton} onClick={newSearch}>New search</button>
                        {!gate?.signedOut && <button type="button" className={styles.quietButton} onClick={onShippingSettings}>{shippingError ? "Check shipping settings" : zip ? `Ships to ${zip} · ${zipIsDefault ? "Use your ZIP" : "Change"}` : "Add shipping ZIP"}</button>}
                    </div>
                </> : null}
        </div>
    </>;
    const finished = !busy && !searchStopped && recommendations.length > 0 &&
        (completion === "complete" || completion === "partial" || completion === "limited");
    const picksTitle = recommendations.length === 1 ? "Best pick" : "Best picks";
    const finishLabel = completion === "complete" ? "Search complete"
        : completion === "limited" ? "Search finished"
        : canContinue && (graded || !dealEvaluation?.recommendations.length) ? "Partially checked" : "Search finished";
    const liveSpots = showingProgressPicks && checkedPhotos.length > 0 && pricedListings.length > 1 &&
        <div className={styles.finishedSpots} data-spots tabIndex={-1}><CardsToBeat key={endedKey} spots={spots} listings={pricedListings} photos={checkedPhotos} onOpen={openCopy} about={leaderAbout}
            left={stillToCheck} leadingId={earlyBest ? recommendations[0].listing.id : undefined} /></div>;
    // A search that was cut off or stopped keeps what it had, without calling a deal.
    const stoppedSpots = showingStoppedSpots &&
            <div className={styles.finishedSpots} data-spots tabIndex={-1}><CardsToBeat key={endedKey} spots={endedSpots} listings={pricedListings} photos={checkedPhotos} onOpen={openCopy}
                left={leftToCheck({ ...work, graded, choosing: true })} /></div>;
    // A copy that isn't in the list below opens here, right under the cards it was picked from.
    const copyOnPage = !phone && openCard && !openInPlace && <div className={styles.openCopy}>
            <ListingCard key={openCard.listing.id} {...openCard} openRequest={0} onClose={closeOnPage} /></div>;
    return <section className={styles.root} aria-label="Pokémon card search">
        <div ref={intro} className={styles.introFold} data-folded={folded || undefined} inert={folded}><div className={styles.introInner}><div className={styles.intro}>
            <div>
                <h2>Find the best <span className={styles.heroFoil} {...foilTilt}>copy.</span></h2>
                <p className={styles.description}>{slab ? `Compare offers for the same printing in ${slab.grader} ${slab.grade}, including shipping.` : "Compare seller photos, card condition and the total with shipping."}</p>
            </div>
            <div className={styles.fan} aria-hidden="true">
                <img src="/favorites/swsh7-215.png" alt="" /><img src="/favorites/sv3pt5-199.png" alt="" /><img src="/favorites/base1-4.png" alt="" />
            </div>
        </div></div></div>
        <form ref={searchForm} className={styles.searchForm} data-scan-match={fromScan && !busy && !result && !plan ? true : undefined} onSubmit={event => {
                if (suggesting && finish.active >= 0) { event.preventDefault(); suggest(suggestions[finish.active]!); return; }
                finish.stop(); void search(event);
            }} aria-busy={busy}
            onKeyDown={event => {
                if (suggesting && event.target === searchField.current && finish.onKey(event, suggestions.length)) return;
                if (event.key === "Escape" && openOption && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    closeOption();
                }
            }}>
            <SearchBox topWhenLow placeholder={largeScan ? "Type a card name" : undefined} boxRef={searchBar} fieldRef={searchField} text={boxText} words={words} prompts={suggesting ? [] : prompts} covers={suggesting ? [] : covers} list={suggesting ? finish.list : undefined} ready={!busy && !result && !suggesting && searchedName.length > 2} open={openOption} onEngage={engage} onOpen={openChoices} onText={text => { finish.start(); update("name", text); }}>
                <SearchButton graded={graded} busy={busy} stage={phase} work={work}
                    partial={completion === "partial" || completion === "limited"} picks={recommendations.length} onStop={cancel} onShowPicks={() => { resultsHeading.current?.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth", block: "start" }); resultsHeading.current?.focus({ preventScroll: true }); }} />
                {active && scanner && !gate?.signedOut && !busy && !result && !plan && (!boxText || fromScan) && !openOption &&
                    <FindScan slot={scanSlot} again={fromScan} large={largeScan} setLarge={setLargeScan} onRead={() => resetSearch(true)}
                        onMiss={(name, result) => {
                            const details = scanDetails(result);
                            changedAfterText.current = new Set(Object.keys(details) as (keyof SearchInput)[]);
                            setForm({ ...initial, name, ...details });
                            setFromScan(true); setLargeScan(true);
                        }} onPick={fillFromCard} />}
            </SearchBox>
            {scanner && <div ref={setScanSlot} />}
            {suggesting && <SuggestionPanel id={finish.id} items={suggestions} typed={boxText.trim()} active={finish.active} onPick={suggest} />}
            <div className={styles.slide} data-open={openOption ? "true" : undefined}><div className={styles.slideInner} inert={!openOption}>
                <SearchChoices sets={{ name: cardSets.picks.find(pick => pick.exact)?.name ?? searchedName.replace(/^./, first => first.toUpperCase()), picks: cardSets.picks, loading: cardSets.loading, chosen: shown.set || filledSet, onPick: chooseSet }}
                    panelRef={optionPanel} kind={shownOption} onClose={closeOption} shown={shown} card={peek.card} settled={peek.settled} choose={choose} budgetError={budgetError}
                    listingType={listingType} onListingType={chooseListingType} />
            </div></div>
            <div className={styles.terms}>
                <button type="button" className={`${styles.term} ${styles.pick}`} aria-label={`${listingType === "auction" ? "Auctions" : "Buy now"}, change listing type`} aria-expanded={openOption === "type"} aria-controls="search-option-panel" onClick={event => openChoices("type", event.detail === 0)}><span>{listingType === "auction" ? "Auctions" : "Buy now"}</span></button>
                {!gate?.signedOut && <button ref={zipButton} type="button" className={styles.term} aria-label={zip ? `Ships to ${zip}. Change ZIP` : zip === undefined ? "Shipping ZIP" : "Add shipping ZIP"} onClick={() => shippingError ? onShippingSettings() : setZipPrompt(true)}><span>{shippingError ? "Check ZIP" : zip ? `To ${zip}` : zip === undefined ? "Ship to" : "Add ZIP"}</span></button>}
                {gate?.hint && <span className={styles.balanceHint}>{gate.hint}</span>}
                <span className={styles.termsEnd}>
                    {(form.name || result || plan) && <button type="button" className={styles.quietButton} onClick={newSearch}>New search</button>}
                    <button type="button" className={styles.quietButton} onClick={() => { finish.stop(); setEveryPrompt(!everyPrompt); }}>{everyPrompt ? "Hide details" : "Add a detail"}</button>
                </span>
            </div>
            {zipIsDefault && !gate?.signedOut && <p className={styles.zipNudge}>Shipping to {DEFAULT_SHIPPING_PLACE}. <button type="button" className={styles.quietButton} onClick={() => setZipPrompt(true)}>Use your ZIP</button></p>}
        {zipPrompt && <ZipPrompt current={zip ?? null} isDefault={zipIsDefault} returnFocus={zipButton} onClose={() => setZipPrompt(false)} />}
        </form>
        {plan && selectedCard && !choicesOpen && !(valueOpen && !phone) && <section className={styles.yourCard} aria-labelledby="your-card-name">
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
                    {plan.choices.filter(card => card.catalogId !== selectedCard.catalogId).slice(0, 3).map(card => {
                        const conflict = choiceConflict(card);
                        return <button key={card.catalogId} type="button" className={styles.altCard} disabled={!!conflict}
                            {...(!conflict && orbitHandlers)} onClick={() => { setPulledCard(card.catalogId); chooseCard(card); }}>
                            <StockPhoto {...catalogArtwork(card, form.edition, form.finish)} where="find" wrapperClass={styles.peek} alt="" width="54" height="75" decoding="async" referrerPolicy="no-referrer" />
                            <span>{card.name}, {card.set} {card.number}{conflict && <small> · {conflict}</small>}</span>
                        </button>;
                    })}
                    {plan.choices.length > 4 ? <button type="button" className={styles.quietButton} onClick={() => setChoicesOpen(true)}>See all {plan.choices.length}</button> : plan.choices.length <= 1 && <button type="button" className={styles.quietButton} onClick={() => { searchField.current?.focus(); searchField.current?.select(); }}>Edit the search</button>}
                </div>
                {!gate?.signedOut && selectedCard.catalogId.startsWith("pkmnprices-") && <button ref={valueLink} type="button" className={`${styles.quietButton} ${styles.goLink} ${styles.valueLink}`} onClick={() => { setValuedPick(bestPick); setValueOpen(true); }}>See its value</button>}
                {plan.requiresReview && !busy && !result && (form.finish === "any" && selectedCard.finishes.length > 1
                    ? <div className={styles.notThis} role="group" aria-labelledby="which-finish"><span id="which-finish">Which finish?</span>
                        {selectedCard.finishes.map(finish => <button key={finish} type="button" className={styles.altCard} {...orbitHandlers} onClick={() => chooseCard(selectedCard, finish)}><span>{finishLabels[finish]}</span></button>)}</div>
                    : <p className={styles.nextHint}>{form.finish === "any" && !selectedCard.finishes.length ? "Add a finish with “Add a detail”, then find deals." : "If this is your card, find deals."}</p>)}
            </div>
        </section>}
        {valueCard && <OpenInPlace open={valueOpen} onClose={() => setValueOpen(false)} title={`${valueCard.name} · ${valueCard.set} ${valueCard.number}`}
            label="The card you're after" closeLabel="Close price lookup" className={styles.lookupRoom} returnFocus={valueLink}>
            {/* The card's own light, as in the box this takes the place of, but dimmer: there is small text all over it. */}
            {selectedArt && !phone && <StockPhoto {...selectedArt} where="find" className={`${styles.artGlow} ${styles.artGlowDim}`} alt="" aria-hidden="true" referrerPolicy="no-referrer" />}
            <FindCardValue key={JSON.stringify([valueCard.catalogId, valueFinish, valueEdition])} foldSales={!phone}
                card={valueCard}
                edition={valueEdition ?? valueCard.edition}
                finish={valueFinish}
                target={slab && ["PSA", "CGC", "BGS"].includes(slab.grader) ? { kind: "graded", grader: slab.grader as "PSA", grade: slab.grade, qualifier: null }
                    : { kind: "raw", condition: pricedPick?.condition ?? valueConditionForFilter(form.condition as RawConditionFilter) ?? "any" }} />
        </OpenInPlace>}
        {plan && !choosingPrinting && !(selectedCard && !choicesOpen) && <section className={`${styles.interpretation} ${plan.choices.length && !selectedCard ? styles.pickPrompt : ""}`} aria-label="Choose your card">
            <div className={styles.selectionHeader}><h3 ref={planHeading} tabIndex={-1}>{plan.choices.length > 0 && !selectedCard && <span className={styles.pickBadge}>Step 2</span>}{plan.choices.length ? "Which card is yours?" : "Check your search"}</h3>
                {selectedCard && <button type="button" className={styles.quietButton} onClick={() => setChoicesOpen(false)}>Keep {selectedCard.name}</button>}</div>
            <p>{plan.requiresArtworkConfirmation
                ? plan.choices.some(card => fitsArtworkFilters(card, form))
                    ? "Check the artwork and card number. Select your printing or edit the search if it’s missing."
                    : "No printing fits these details. Check the set, card number, finish and edition."
                : plan.truncated ? "Showing some matches. Add the set or card number if yours is missing." : plan.choices.length ? `We found ${plan.choices.length === 1 ? "a match" : `${plan.choices.length} matches`}. Pick yours to start comparing listings.` : plan.criteria.set && plan.criteria.number ? "Check the set and full number against the bottom of the card. Edit either detail if it differs." : graded ? "Add the set and card number. Graded copies are compared for one exact printing." : "Add a set or card number to narrow these results."}</p>
            {plan.choices.length > 0 && <div className={styles.catalogChoices}>{plan.choices.map(card => {
                const conflict = choiceConflict(card);
                return <button key={card.catalogId} type="button" disabled={!!conflict} onClick={() => chooseCard(card)} aria-pressed={selectedCatalogId === card.catalogId}>
                    <StockPhoto {...catalogArtwork(card, form.edition, form.finish)} where="find" wrapperClass={styles.choiceThumb} alt="" width="54" height="75" decoding="async" referrerPolicy="no-referrer" />
                    <span className={styles.choiceText}><strong>{card.name} · {card.number}</strong><span>{card.set}{card.year ? ` · ${card.year}` : ""}{card.finishes.length ? ` · ${card.finishes.map(finish => finishLabels[finish]).join(" / ")}` : ""}</span>
                        {conflict && <span>{conflict}</span>}</span>
                    {!conflict && <span className={styles.choiceGo} aria-hidden="true">Select →</span>}
                </button>;
            })}</div>}
        </section>}
        {!busy && !error && !result && resumeId && !gate?.signedOut && knownZip.current !== undefined &&
            <button type="button" className={`${styles.textButton} ${styles.nextStep}`} onClick={() => void resumeSearch()}>{resumeLabel()}</button>}
        {/* Finished searches get a summary rail: beside the results from 1180 px, after them on narrower screens. */}
        {listingType === "auction" && auctions.state.status !== "idle" && auctions.state.request ? <AuctionResults state={auctions.state}
            cardLabel={[resultCriteria?.name ?? form.name, resultCriteria?.number ?? form.number].filter(Boolean).join(" ") + (resultCriteria && resultCriteria.grader !== "raw" ? `, ${resultCriteria.grader} ${resultCriteria.grade}` : `, ${conditionLabel.toLowerCase()}`)}
            onWindowChange={showAuctionWindow} onCheckMore={auctions.checkMore}
            onRetry={() => void auctions.start({ ...auctions.state.request!, preparationId: undefined })}
            onBuyNow={() => { chooseListingType("buy-now"); void search(); }} /> :
        <div className={styles.lay} data-rail={showSummary || undefined} style={listingTop}>
        {!showSummary && statusBlock}
        <div ref={results} className={styles.layMain} data-early={earlyBest || undefined} data-pick-first={pickFirst || undefined}>
        {choosingPrinting && <section className={`${styles.interpretation} ${styles.printingPicker}`} aria-label="Choose a photographed printing">
            <h3 ref={printingHeading} tabIndex={-1}>Which version are you looking for?</h3>
            <p>Choose a version from the seller photos to compare {graded ? "graded copies and prices" : "condition and price"}.</p>
            <div className={styles.catalogChoices}>{printingGroups.map(group => <button type="button" key={group.key} onClick={() => void continueWorkflow(group)}>
                <span className={styles.choiceText}><strong>{group.card.name} · {group.card.number}</strong><span>{group.card.set} · {!group.criteria.finish || group.criteria.finish === "any" ? "Any finish" : finishLabels[group.criteria.finish]} · {group.listingIds.length}{"\u00a0"}{group.listingIds.length === 1 ? "listing" : "listings"}</span></span>
                <span className={styles.choiceGo} aria-hidden="true">Select →</span>
            </button>)}</div>
        </section>}
        {!pickFirst && liveSpots}
        {!busy && freshResults && (completion === "partial" && canContinue && (graded || !dealEvaluation?.recommendations.length) || searchStopped) && workflow.current && <button type="button" className={`${styles.textButton} ${styles.nextStep}`} onClick={() => void continueWorkflow()}>Finish checking</button>}
        {searchStopped && <p className={styles.notice} role="status">{stopTrouble ? "The server hasn't confirmed the stop, so this search may still be running. Trying again until it does."
            : "Search stopped. Completed analysis is retained; continue or start a new search."}</p>}
        {limitNote && <p className={styles.limitNote} role="status">{limitNote}</p>}
        {error && <div className={styles.error} role="alert"><strong><StatusIcon tone="error" />Search update</strong><p>{error}</p>
            {!busy && (canReattach || resumeId || form.name.trim()) && <button type="button" className={`${styles.textButton} ${styles.nextStep}`}
                onClick={() => void (canReattach ? continueWorkflow() : resumeId && !result ? resumeSearch() : search())}>{canReattach || resumeId && !result ? resumeLabel() : "Try search again"}</button>}
        </div>}
        {!pickFirst && <>{stoppedSpots}{copyOnPage}</>}
        {result && !choosingPrinting && !(error && !completion && !recommendations.length) && <section className={styles.results} aria-label="Search results">
            <div className={styles.resultsHeader} data-picks={finished || undefined}><div>
                {finished && <span className={styles.finishLabel}>{finishLabel}</span>}
                <h2 ref={resultsHeading} tabIndex={-1}>{busy ? recommendations.length ? graded ? "Verified copies so far" : "Leading" : "Comparing current listings" : !freshResults ? "Previous search results" : ranked?.recommendations.length ? finished ? picksTitle : graded ? "Verified copies" : "Copies that passed" : remaining.length ? "Listings found" : graded ? "No verified match" : incompleteRaw ? "Search incomplete" : form.condition === "mint" ? "No Mint copy passed the checks" : "No matching listing in this search"}</h2>{!earlyBest && <p>{result.query}</p>}</div><p className={styles.timestamp} hidden={earlyBest}>Checked {time(result.checkedAt)}<br />{result.searched.toLocaleString("en-US")} listings read</p></div>
            {pickSales.length > 0 && <details className={styles.searchCoverage}>
                <summary className={estimate ? styles.estimate : undefined}>
                    {estimate && <span>Past sales estimate <strong>{money(estimate.price)}</strong></span>}
                    <span>{estimate ? estimate.salesUsed : "Recent"} {graded ? `${slab.grader} ${slab.grade}` : CONDITION_NAMES[bestPick!.condition!]} sales{!estimate && " for this printing"}</span>
                    {caution && <span>{caution}</span>}
                </summary>
                {estimate && <p>For the top pick’s printing. Recent eBay sales carry more weight.</p>}
                <p>{graded ? "Sales are grouped by printing, grading company and grade. Sale prices may exclude shipping." : "Only ungraded sales whose title gives the same condition as the best pick. Sale prices may exclude shipping."}</p>
                {pickSales.map(comparison => <section key={JSON.stringify([comparison.identity, comparison.grader, comparison.grade])} aria-label={`${comparison.grader === "raw" ? CONDITION_NAMES[bestPick!.condition!] : comparison.label}, ${comparison.identity.set}, ${comparison.identity.edition}`}>
                    <h3>{comparison.grader === "raw" ? CONDITION_NAMES[bestPick!.condition!] : comparison.label} · {money(comparison.median)} median</h3>
                    <p>{comparison.identity.name} · {comparison.identity.set} · {comparison.identity.number} · {isOneEditionSet(comparison.identity.set) ? "" : `${{ unlimited: "Unlimited", "first-edition": "1st Edition", shadowless: "Shadowless" }[comparison.identity.edition]} · `} {{ holo: "Holo", "non-holo": "Non-holo", "reverse-holo": "Reverse holo" }[comparison.identity.finish]}</p>
                    <p>{comparison.sampleSize} recorded sale{comparison.sampleSize === 1 ? "" : "s"} · last {comparison.periodDays} days · checked {time(comparison.checkedAt)}</p>
                    {comparison.grader !== "raw" && <p>{comparison.note}</p>}
                    <ul>{comparison.sales.slice(0, 3).map(sale => <li key={sale.id}><a href={sale.url} target="_blank" rel="noopener noreferrer">{money(sale.price)} · {new Date(sale.soldAt).toLocaleDateString()} · {sale.title}</a></li>)}</ul>
                </section>)}
            </details>}
            {checkedTotal !== null && <p className={styles.checkedPrice}>Lowest matching pick <strong>{money(checkedTotal)}</strong> delivered · In stock when checked</p>}
            {(changed || destinationChanged || !resultCriteria) && <p className={styles.notice} role="status">{destinationChanged ? "Shipping destination changed." : "Your search details have changed."} Search again for updated results.</p>}
            {result.priceRange && <p className={styles.appliedBudget}>Price range: {priceRangeLabel(result.priceRange)} total · before tax</p>}
            <p className={styles.resultNotice}>{!freshResults ? "These results belong to the previous search. Search again to compare your updated selection." : ranked?.recommendations.length ? graded ? busy ? "These copies passed the label and shipping checks. Prices may change as we check more offers." : checkedTotal !== null ? "Before tax. Other listings may be unverified." : "Picks include shipping, before tax. Other listings may be unverified." : busy ? `Still checking ${stillToCheck.count && stillToCheck.label !== "not checked" ? `${stillToCheck.count} more ${stillToCheck.count === 1 ? "copy" : "copies"}` : "prices"}, so a better one may take its place.` : checkedTotal !== null ? "Prices are before tax. Condition is based on seller photos." : `Prices include shipping, before tax. We judge condition from the seller’s photos.${searchStopped ? "" : " We rechecked these prices at the end of the search."}` : busy ? "Your best deals appear here once the matching copies are checked." : remaining.length ? "Open a listing to see its seller photos and completed analysis." : graded ? (setAside.length ? "Review the listings set aside below to see why they didn’t qualify." : "No copy of this printing and grade passed every check.") : incompleteRaw ? keptBeforeStop ? "Checking stopped before the best deals were picked. The copies checked so far are above." : "No offer was verified before checking stopped." : result.priceRange ? "No listing matched this card and price range." : "No matching offers passed the photo and price checks."}</p>
            {autoReviewNote && <p className={styles.autoReviewNote}>{autoReviewNote}</p>}
            {!ranked?.recommendations.length && result.mode !== "discovery" && form.finish === "any" && <button type="button" className={`${styles.textButton} ${styles.nextStep}`} onClick={() => focusOption("finish")}>Choose a finish to narrow the comparison</button>}
            <LiveRanking live={busy && graded} className={finished ? `${styles.otherListings} ${styles.bestPicks}` : styles.otherListings} label={finished ? picksTitle : graded ? "Verified copies" : "Copies that passed"}>{recommendations.map(({ listing }, index) => <ListingCard key={listing.id} {...pickCard(index)}
                compact={index > 0 && !busy && freshResults} rank={index + 1} pickTotal={recommendations[0]?.listing.total ?? null}
                pickAssessment={reviewStates[recommendations[0]?.listing.id ?? ""]?.result?.conditionAssessment} leading={earlyBest && index === 0}
                pickEdition={editionOf(reviewStates[recommendations[0]?.listing.id ?? ""]?.result)} reveal={revealId === listing.id} />)}</LiveRanking>
            {finished && !graded && !pickProvisional && endedSpots.length > 1 && <details className={styles.searchCoverage}>
                <summary>Compare copies by condition</summary>
                <CardsToBeat title="Lowest prices by condition" spots={endedSpots} listings={pricedListings} photos={checkedPhotos} onOpen={openCopy}
                    bestId={recommendations[0].listing.id} unchecked={neverOpened - notWorthOpening} notWorthOpening={notWorthOpening} />
            </details>}
            {/* Keep partial coverage visible even when the completed checks produced picks. */}
            <details className={styles.searchCoverage} hidden={earlyBest}><summary>What was checked</summary>
                <p>We scanned {result.searched} eBay listings. We use seller photos to check {graded ? "the printing, grading company and label grade" : "the printing and condition"}. We compare matching offers by price with shipping before tax.</p>
                {!busy && !graded && identifiedCount > 0 && <p>{identifiedCount} photo checks · {matchedCount} possible matches · {assessedCount} condition reviews</p>}
                {!busy && neverOpened > notWorthOpening && <p>Some listings didn’t reach a final check. Only verified offers are compared.</p>}
                {!busy && recommendations.length > 0 && notWorthOpening > 0 && <p>We left {notWorthOpening.toLocaleString("en-US")} {notWorthOpening === 1 ? "listing" : "listings"} unopened. Going by the price, delivery and title, {notWorthOpening === 1 ? "it" : "they"} couldn’t beat the copies here.</p>}
                {!busy && !graded && missingPhotos > 0 && <p>{missingPhotos} {missingPhotos === 1 ? "listing" : "listings"} had no usable photos.</p>}
                {!busy && !graded && missingTotals > 0 && <p>{missingTotals} possible {missingTotals === 1 ? "match" : "matches"} lacked a delivered price.</p>}
                {!busy && deferredCount > 0 && <p>We saw the asking price only for {deferredCount} other {deferredCount === 1 ? "listing" : "listings"}. Shipping and photos were not verified.</p>}
                {!busy && priceOnlyCount > 0 && <p>We checked prices and shipping for {priceOnlyCount} other {priceOnlyCount === 1 ? "listing" : "listings"} without reviewing the photos.</p>}
            </details>

            {!busy && remaining.length > 0 && <div className={styles.candidates}><button type="button" className={styles.candidateToggle} aria-expanded={candidatesOpen} aria-controls="candidate-listings" onClick={() => setCandidatesOpen(!candidatesOpen)}><span>{remaining.length} other checked {remaining.length === 1 ? "copy" : "copies"}</span><span aria-hidden="true">{candidatesOpen ? "−" : "+"}</span></button>{candidatesOpen && <div id="candidate-listings" className={styles.otherListings}>{remaining.slice(0, shownCandidates).map(item => <ListingCard key={item.id} {...otherCard(item)} />)}</div>}</div>}
            {!busy && graded && setAside.length > 0 && <details className={styles.searchCoverage}><summary>{setAside.length} {setAside.length === 1 ? "listing" : "listings"} set aside</summary><p>These listings lacked a usable label, did not match the printing or fell outside your search settings.</p><ul>{setAside.map(item => <li key={item.id}><a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a>{reviewStates[item.id]?.result?.warnings[0] && <p>{reviewStates[item.id]!.result!.warnings[0]}</p>}</li>)}</ul></details>}
            {!busy && !incompleteRaw && !recommendations.length && !remaining.length && <div className={styles.noResults}><span className={styles.noResultsIcon}><SearchIcon /></span><p>{graded ? "Try the card name with its set and printed number." : result.priceRange ? "Try widening the price range or changing the condition to see more listings." : "Check the selected printing and condition, or search a shorter card name."}</p><button type="button" className={`${styles.textButton} ${styles.nextStep}`} onClick={() => searchField.current?.focus()}>Edit the search</button></div>}
            {candidatesOpen && remaining.length > shownCandidates && <button type="button" className={styles.textButton} onClick={() => setShownCandidates(value => value + 6)}>Show more listings ({shownCandidates} of {remaining.length} shown)</button>}
        </section>}
        {/* Read and tabbed through in the order they are seen. */}
        {pickFirst && <>{liveSpots}{stoppedSpots}{copyOnPage}</>}
        </div>
        {showSummary && statusBlock}
        </div>}
        {!result && !busy && !plan && <>
            {recent(<FavoriteCards onChoose={fillFromCard} valued={favoriteValue?.id} onValue={gate?.signedOut ? undefined : (card, opener) => {
                favoriteLink.current = opener;
                setFavoriteValue(open => open?.id === card.id ? null : card);
            }} />)}
            <OpenInPlace open={favoriteValue !== null} onClose={() => setFavoriteValue(null)} title={favoriteValue ? `${favoriteValue.name} · ${favoriteValue.set} ${favoriteValue.number}` : ""}
                label="What it's worth" closeLabel="Close price lookup" className={styles.lookupRoom} returnFocus={favoriteLink}>
                {favoriteValue && <CardValueLookup card={favoriteValue} finish={favoriteValue.finish as "holo"} foldSales={!phone} />}
            </OpenInPlace>
        </>}
        <Drawer wide open={phone && openCard !== null} onClose={closeListing} title="Listing details">
            {phone && openCard && <ListingCard key={openCard.listing.id} {...openCard} framed onRefineSearch={field => { closeListing(); refineSearch(field); }} onClose={closeListing} />}
        </Drawer>
        <details className={styles.searchCoverage}><summary>{graded ? "About graded cards" : PHOTO_GRADES_SHOWN ? "About our photo grades" : "About our condition checks"}</summary>{graded ? <p>We read the grading company and grade from the same label, then check the card, set, number, edition and finish. We compare matching copies by price plus shipping. A certificate number is optional. Photos cannot prove authenticity.</p> : <p>{PHOTO_GRADES_SHOWN ? "Pokescout grades each card from the seller's photos. These are not PSA or CGC grades, and they don't" : "Pokescout checks each card's condition from the seller's photos. That doesn't"} authenticate the card, and hidden wear can affect the actual condition. Certified slab grades are shown separately. Recommended copies receive automatic identity and condition checks before the final deal comparison.</p>}</details>
        <p className={styles.footnote}>Independent collector’s tool. Not affiliated with Pokémon or eBay. Searching never buys or bids on anything.</p>
    </section>;
}
