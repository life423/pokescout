import { useEffect, useId, useLayoutEffect, useReducer, useRef, useState, type FormEvent, type ReactNode, type RefObject } from "react";
import type { SearchListing } from "../../../../shared/card-search.ts";
import type { DealRecommendation } from "../../../../shared/deals.ts";
import type { IdentityField, IdentityObservation, ListingReview, ListingReviewMode } from "../../../../shared/listing-review.ts";
import type { ListingChatMessage, ListingChatResponse } from "../../../../shared/listing-chat.ts";
import { ConditionReport } from "./ConditionReport.tsx";
import { conditionAreas, conditionSummary, copyPhotos, sellerCaution } from "../../../../shared/copy-evidence.ts";
import { SellerPhotoGallery, type PhotoView } from "./SellerPhotoGallery.tsx";
import { useOpenedLayout } from "./opened-layout.ts";
import styles from "./SearchListingCard.module.css";
import { useBack } from "../../back.ts";
import { showWhole } from "../../keyboard.ts";
import { agreesWithSeller, SELLER_CREASE, sellerCeiling } from "../../../../shared/condition-wording.ts";
import { differsFromName, sellerFeedbackNote } from "./search-workflow.ts";
import { conditionNote, PHOTO_GRADES_SHOWN } from "../../../../shared/photo-grades.ts";
import { excludedReview } from "../../../../shared/search-pipeline.ts";
import { normalizeCardNumber } from "../../../../shared/card-number.ts";
import { canonicalBaseSet2 } from "../../../../shared/sets.ts";
import { plainText } from "../../../../shared/text.ts";
import { isTwoEditionSet } from "../../../../shared/catalog-photo.ts";
import { StatusIcon } from "../common/StatusIcon";
import { SlabLabel } from "../common/SlabLabel";
import { ConditionMark } from "../common/ConditionMark.tsx";
import foil from "../common/Foil.module.css";
import { arrivalText } from "./leader-facts.ts";
import type { PickExplanation } from "./pick-explanation.ts";
import { besideBestPick } from "./runner-up.ts";

/** Until the search is completely done, a copy that passed is only marked as passing: no deal, best or lowest wording. */
const PROVISIONAL_LABEL = { graded: "Verified copy", raw: "Passed checks" } as const;
const gradedLabels: Record<NonNullable<DealRecommendation["alternative"]>, string> = {
    next: "Next best deal", third: "Third best deal", tie: "Tied for best deal", "tie-second": "Tied for second",
};

export type ReviewState = { result?: ListingReview; error?: string; stopped?: boolean };
export type ReviewControls = { state?: ReviewState; loading: boolean; queued?: boolean; onStop: () => void;
    onLoadDetails?: () => void; detailsLoading?: boolean; detailsError?: string; loadingMode?: ListingReviewMode };
export type CardQuestionMessage = ListingChatMessage;
export type AskCardQuestion = (question: string, history: CardQuestionMessage[]) => Promise<Pick<ListingChatResponse, "answer" | "photoIndices">>;
interface Props {
    listing: SearchListing;
    discovery?: boolean;
    review?: ReviewControls;
    recommendation?: "best-overall" | "good-deal" | null;
    whyThisPick?: string;
    /** The finished comparison for a pick: headline, compared copies and condition notes. */
    explanation?: PickExplanation;
    alternative?: DealRecommendation["alternative"];
    provisional?: boolean;
    /** Plays the deal reveal: one foil pass across the card when a search finishes with it on top. */
    reveal?: boolean;
    onAsk?: AskCardQuestion;
    chatDisabled?: boolean;
    chatDisabledReason?: string;
    onRefineSearch?: (field: "edition" | "finish") => void;
    /** A finished runner-up shows as a compact ranked row (its place, condition, how it differs from the pick, price) and opens into the full card on tap. */
    compact?: boolean;
    rank?: number;
    pickTotal?: number | null;
    /** What the photos of the best pick show, so another copy can say how it differs. */
    pickAssessment?: ListingReview["conditionAssessment"];
    /** The search is still running and this ungraded copy is ahead: the pick's own layout, without its color or its claims. */
    leading?: boolean;
    /** The best pick's edition. Another copy names its own only when it differs. */
    pickEdition?: string | null;
    /** Set when the card fills a panel of its own: it is always open, and hiding its details closes the panel. */
    onClose?: (forAnother?: boolean) => void;
    /** The panel around it has its own close button. */
    framed?: boolean;
    /** Changes each time something elsewhere on the page asks for this copy: it opens where it is and comes into view. */
    openRequest?: number;
    /** Shared by the listings on one page: how to close the one that is open. */
    openOne?: RefObject<OpenListing | null>;
    /** Shared the same way: what was asked about each of them. */
    chats?: Chats;
}

const money = (value: number | null) => value === null ? "Not quoted" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
const time = (value: string) => new Date(value).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const labels: Record<IdentityField, string> = { name: "Card name", number: "Card number", set: "Set", language: "Language", finish: "Finish", edition: "Edition", year: "Year", grader: "Grading", grade: "Grade" };
const missingFields: Record<string, IdentityField> = {
    "The exact card name is not confirmed in item specifics.": "name",
    "English language is not confirmed in item specifics.": "language",
    "The requested year is not confirmed in item specifics.": "year",
    "The exact card number is not confirmed.": "number",
    "The set is not confirmed in item specifics.": "set",
    "The finish is not confirmed in item specifics.": "finish",
    "The selected printing is not confirmed.": "edition",
    "The seller has not confirmed that the card is ungraded.": "grader",
    "The grading company is not confirmed in item specifics.": "grader",
    "The exact grade is not confirmed in item specifics.": "grade",
};
const editionQuestion = "Choose the printing to avoid comparing different editions.";
const finishQuestion = "Choose a finish to compare the same printing.";
const conciseQuestions: Record<string, string> = {
    [editionQuestion]: "Choose an edition in the search options to compare the same printing.",
    [finishQuestion]: "Choose a finish in the search options to compare the same printing.",
    "A photo may be a stock image; it does not establish the actual copy for sale.": "Possible stock photo; the pictured copy may differ from the card for sale.",
    "The photos may show more than one card; they do not establish which copy is for sale.": "The photos may show multiple cards; ask the seller which one is for sale.",
    "Some photos are too unclear to establish the printing.": "The photos don’t show the printing marks clearly.",
    "The card condition is not confirmed by the seller.": "The seller has not specified the card’s condition.",
    "Delivery cost is not confirmed for your destination.": "eBay hasn’t given a shipping cost.",
    "No usable seller photos were available. Open the listing to inspect the available evidence.": "Photos could not be checked. Inspect the seller’s photos on eBay.",
};
function safeUrl(value: string | null, photo = false) {
    if (!value) return null;
    try {
        const url = new URL(value);
        return url.protocol === "https:" && !url.username && !url.password && !url.port &&
            (photo ? /(^|\.)ebayimg\.com$/.test(url.hostname) : /(^|\.)ebay\.com$/.test(url.hostname)) ? url.href : null;
    } catch { return null; }
}
function sourceLabel(source: IdentityObservation["source"], photoIndex: number | null) {
    return source === "photo" ? `Photo ${photoIndex ?? "—"}` : source === "title" ? "Listing title" : "Seller details";
}
function valueLabel(field: IdentityField, value: string) {
    const normalized = value.trim().toLowerCase();
    if (field === "grader") return /^(raw|ungraded)$/.test(normalized) ? "Ungraded" : value.toUpperCase();
    if (field === "finish") return ({ holo: "Holo", "reverse-holo": "Reverse holo", "non-holo": "Non-holo" } as Record<string, string>)[normalized] ?? value;
    if (field === "edition") return ({ "first-edition": "1st Edition", "1st edition": "1st Edition", unlimited: "Unlimited", shadowless: "Shadowless" } as Record<string, string>)[normalized] ?? value;
    return value;
}

/** The edition the photos or the catalog settled, as shown to the buyer. */
export function editionOf(review: ListingReview | null | undefined): string | null {
    const fact = review?.slabLabel?.edition ?? review?.resolvedIdentity?.find(item => item.field === "edition" && (item.source === "photo" || item.source === "catalog"))?.value;
    const label = fact ? valueLabel("edition", fact) : null;
    return label && ["1st Edition", "Unlimited", "Shadowless"].includes(label) ? label : null;
}

const SET_EXTRAS = /\b(?:(?:19|20)\d\d|pok[eé]mon|tcg|wotc|wizards of the coast|(?:1st|first|unlimited) (?:edition|ed)|shadowless|unlimited|english)\b/g;

// Presentation only. Keep the original observations and review intact for eligibility and ranking.
function differsFromSet(value: string, identified: string) {
    const key = (name: string) => {
        // "1999 Pokemon Base Set 1st Edition" and "1st Edition" alone name no other set.
        const text = plainText(name).replace(/^set /, "").replace(SET_EXTRAS, " ").replace(/\s+/g, " ").trim().replace(/^base$/, "base set");
        return /^bs ?2$/.test(text) ? "base set 2" : canonicalBaseSet2(text);
    };
    const seller = key(value);
    return !!seller && !/^(?:unknown|not specified|not listed|not provided|n a|none|does not apply)$/.test(seller) && seller !== key(identified);
}

/** "013/102" and "13/102" are one card number, so they share a row. */
function evidenceKey(field: IdentityField, value: string) {
    const number = field === "number" ? normalizeCardNumber(value) : null;
    return `${field}:${number && number.number !== null ? JSON.stringify(number) : value.trim().toLowerCase().replace(/\s+/g, " ")}`;
}
function groupEvidence(observations: IdentityObservation[]) {
    const groups = new Map<string, { field: IdentityField; value: string; sources: IdentityObservation[] }>();
    for (const observation of observations) {
        const value = valueLabel(observation.field, observation.value);
        const key = evidenceKey(observation.field, value);
        const group = groups.get(key) ?? { field: observation.field, value, sources: [] };
        if (!group.sources.some(source => source.source === observation.source && source.photoIndex === observation.photoIndex && source.evidence === observation.evidence && source.relation === observation.relation)) group.sources.push(observation);
        groups.set(key, group);
    }
    return [...groups.values()];
}
function summarizeQuestions(questions: string[]) {
    const missing = new Set<IdentityField>();
    const other: string[] = [];
    for (const question of questions) {
        if (question === "Listing details have not been refreshed.") continue;
        if (missingFields[question]) { missing.add(missingFields[question]); continue; }
        const fields = /^Still unclear: ([a-z, ]+)\.$/.exec(question)?.[1]?.split(", ");
        if (fields?.length && fields.every(field => Object.hasOwn(labels, field))) {
            fields.forEach(field => missing.add(field as IdentityField)); continue;
        }
        other.push(conciseQuestions[question] ?? question);
    }
    return [...new Set([...other, ...(missing.size ? [`Not shown in the listing: ${[...missing].map(field => labels[field].toLowerCase()).join(", ")}.`] : [])])];
}

function Photo({ url, alt, className }: { url: string | null; alt: string; className?: string }) {
    const [failed, setFailed] = useState(false);
    useEffect(() => setFailed(false), [url]);
    return <div className={`${styles.photoFrame} ${className ?? ""}`}>{url && !failed
        ? <img src={url} alt={alt} loading="lazy" onError={() => setFailed(true)} />
        : <span className={styles.noPhoto}><svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round"><rect x="5" y="2.5" width="14" height="19" rx="2" /><path d="M8 6h8v6H8z" /></svg>Photo unavailable</span>}</div>;
}

const STARTERS = ["How are the back corners?", PHOTO_GRADES_SHOWN ? "What holds the grade back?" : "Where is the wear?"], EDITION_STARTER = "Is this the 1st Edition?";
const SLAB_STARTERS = ["What does the label say?", "Which printing is this?", "Any concerns about the holder?"];
/** What was asked about one copy, and what came back. It outlives the opened listing, which closes when another one opens. */
interface Chat { question: string; messages: (CardQuestionMessage & { photoIndices?: number[] })[]; pending: boolean; error: string; shown: Set<() => void> }
export type Chats = Map<string, Chat>;
function CardQuestions({ onAsk, graded, editions, disabled, disabledReason, chatKey, chats, renderPhotos, field }: { graded: boolean; /** The card's set was printed in more than one edition. */ editions: boolean; onAsk: AskCardQuestion; disabled: boolean;
    disabledReason?: string; /** Changes when the listing or what its photos showed does: that starts over. */ chatKey: string; chats: Chats; renderPhotos: (indices: number[], context: string) => ReactNode; field: RefObject<HTMLTextAreaElement | null> }) {
    const [, draw] = useReducer((count: number) => count + 1, 0);
    if (!chats.has(chatKey)) chats.set(chatKey, { question: "", messages: [], pending: false, error: "", shown: new Set() });
    const chat = chats.get(chatKey)!, { question, messages, pending, error } = chat;
    useLayoutEffect(() => { chat.shown.add(draw); return () => { chat.shown.delete(draw); }; }, [chat]);
    const change = (next: Partial<Chat>) => { Object.assign(chat, next); chat.shown.forEach(redraw => redraw()); };
    const form = useRef<HTMLFormElement>(null), seen = useRef({ messages, error });
    const fieldId = useId();
    // Set by a drag or a wheel while the answer is on its way: they went to look at something, so its arrival leaves them there, until they are back at the box.
    const scrolled = useRef(false);
    useEffect(() => {
        if (!pending) return;
        const theirs = () => { scrolled.current = true; };
        for (const type of ["touchmove", "wheel"]) document.addEventListener(type, theirs, { capture: true, passive: true });
        return () => { for (const type of ["touchmove", "wheel"]) document.removeEventListener(type, theirs, { capture: true }); };
    }, [pending]);
    // A question, its answer or an error pushes the box down; the page follows, so the newest words and the box stay in view.
    useEffect(() => {
        if (seen.current.messages !== messages || seen.current.error !== error) if ((messages.length || error) && !scrolled.current && form.current) showWhole(form.current, "smooth");
        seen.current = { messages, error };
    }, [messages, error]);
    async function ask(event?: FormEvent, asked?: string) {
        event?.preventDefault();
        const text = (asked ?? question).trim();
        if (!text || disabled || pending) return;
        scrolled.current = false;
        const history = messages.slice(-8).map(({ role, text: message }) => ({ role, text: message }));
        change({ messages: [...messages, { role: "user" as const, text }].slice(-12), question: "", error: "", pending: true });
        try {
            const reply = await onAsk(text, history);
            if (typeof reply.answer !== "string" || !reply.answer.trim()) throw new Error("The answer was empty. Try asking again.");
            const photoIndices = Array.isArray(reply.photoIndices) ? [...new Set(reply.photoIndices.filter(index => Number.isInteger(index) && index > 0))] : [];
            change({ messages: [...chat.messages, { role: "assistant" as const, text: reply.answer, photoIndices }].slice(-12), pending: false });
        } catch (cause) {
            change({ messages: chat.messages.slice(0, -1), question: chat.question.trim() ? chat.question : text, pending: false,
                error: cause instanceof Error ? cause.message : "The answer could not load. Please try again." });
        }
    }
    return <section className={styles.askPanel} data-part="ask" aria-labelledby={`${fieldId}-title`}>
        <div className={styles.askHeading}><h4 id={`${fieldId}-title`}>Ask about this copy</h4><p className={styles.visuallyHidden}>Answers come from this listing's own photos.</p></div>
        <div className={styles.chatBody}>
            {messages.length > 0 && <div className={styles.conversation} role="log" aria-live="polite" aria-relevant="additions">{messages.map((message, index) => <div key={index} className={message.role === "user" ? styles.userMessage : styles.answerMessage}>
                <strong>{message.role === "user" ? "You" : "Pokescout"}</strong><p>{message.text}</p>
                {message.photoIndices?.length ? renderPhotos(message.photoIndices, "answer") : null}
            </div>)}</div>}
            {pending && <p className={styles.chatPending} role="status"><span className={styles.spinner} aria-hidden="true" />Reading what the photos showed…</p>}
            {error && <p className={styles.error} role="alert"><StatusIcon tone="error" />{error}</p>}
            {disabled && <p className={styles.caption}>{disabledReason || "You can ask once this copy's photos are checked."}</p>}
            <form ref={form} className={styles.questionForm} data-keyboard-top="whole" onPointerDown={() => { scrolled.current = false; }} onInput={() => { scrolled.current = false; }} onSubmit={event => void ask(event)} aria-busy={pending}>
                <label htmlFor={fieldId} className={styles.visuallyHidden}>Your question about this copy</label>
                <textarea ref={field} id={fieldId} value={question} onChange={event => change({ question: event.target.value })} rows={1} maxLength={500}
                    placeholder={graded ? "Ask about the label or holder" : "Any creases on the back?"} disabled={disabled}
                    onKeyDown={event => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void ask(); } }} />
                {/* A tap leaves the cursor in the box, so a phone's keyboard stays up. */}
                <button type="submit" onPointerDown={event => event.preventDefault()} onMouseDown={event => event.preventDefault()} disabled={disabled || pending || !question.trim()}>{pending ? "Answering…" : "Ask"}</button>
            </form>
            {!messages.length && !disabled && <div className={styles.starters} aria-label="Suggested questions">{(graded ? SLAB_STARTERS : editions ? [...STARTERS, EDITION_STARTER] : STARTERS).map(starter =>
                <button key={starter} type="button" disabled={pending} onClick={() => void ask(undefined, starter)}>{starter}</button>)}</div>}
        </div>
    </section>;
}

/** Closes the listing that is open, because another one is opening. */
export type OpenListing = RefObject<() => void>;

/** The card's id in the page, so a compared copy can be brought into view. */
export const listingDomId = (id: string) => `listing-${id.replace(/[^A-Za-z0-9_-]/g, "-")}`;

const certificateUrl = (grader: string, number: string) => !/^\d{6,12}$/.test(number) ? null
    : grader === "PSA" ? `https://www.psacard.com/cert/${number}/psa`
    : grader === "CGC" ? `https://www.cgccards.com/certlookup/${number}/`
    : `https://www.beckett.com/grading/card-lookup?flag=1&item_type=BGS&item_id=${number}`;
function Certificate({ label, cert }: { label: NonNullable<ListingReview["slabLabel"]>; cert: NonNullable<ListingReview["certificate"]> }) {
    const url = certificateUrl(label.grader, cert.number);
    if (!url) return null;
    const status = cert.status === "matched" ? "Record matches card and grade" : cert.status === "conflict" ? "Certificate conflict"
        : cert.status === "inconclusive" ? "Record inconclusive" : "Record not verified";
    return <p className={styles.cert}>
        <a href={url} target="_blank" rel="noopener noreferrer">{label.grader} #{cert.number} ↗</a>
        <span>{cert.source === "seller" ? "Seller provided" : "Read from photos"} · {status}</span>
    </p>;
}

export function SearchListingCard({ listing, discovery = false, review, recommendation = null, alternative, provisional, reveal = false, whyThisPick, explanation, onAsk, chatDisabled = false, chatDisabledReason, onRefineSearch, compact = false, rank, pickTotal = null, pickAssessment, leading = false, pickEdition = null, onClose, framed = false, openRequest, openOne, chats }: Props) {
    const [expanded, setExpanded] = useState(Boolean(onClose));
    const rowToggle = useRef<HTMLButtonElement>(null);
    const restoreFocus = useRef(false);
    useEffect(() => {
        if (restoreFocus.current) rowToggle.current?.focus();
        restoreFocus.current = false;
    }, [expanded]);
    const [detailsVisited, setDetailsVisited] = useState(Boolean(onClose));
    const cardElement = useRef<HTMLElement>(null);
    const layout = useRef<HTMLDivElement>(null);
    const askFirst = useOpenedLayout(cardElement, layout, expanded);
    // Where the card stood when it was opened: another one closing above it must not carry it away.
    const stoodAt = useRef<number | null>(null);
    const [ownChats] = useState<Chats>(() => new Map());
    const arrivalFrame = useRef(0), opening = useRef<Animation | null>(null);
    const closeForAnother = useRef(() => {});
    closeForAnother.current = () => { if (onClose) onClose(true); else setExpanded(false); };
    const heightBefore = useRef<number | null>(null);
    const [arrivals, setArrivals] = useState(0);
    const handledRequest = useRef<number | undefined>(undefined);
    const thumbButton = useRef<HTMLButtonElement>(null);
    const galleryBox = useRef<HTMLDivElement>(null);
    const flightStart = useRef<DOMRect | null>(null);
    const [photoRequest, setPhotoRequest] = useState<{ url: string; requestId: number } | null>(null);
    // Which photos the gallery shows: all, front, back, or the photos behind one condition finding.
    const [photoView, setPhotoView] = useState("all");
    const questionField = useRef<HTMLTextAreaElement>(null);
    const panelId = useId();
    const titleId = useId();
    const report = review?.state?.result;
    const excluded = excludedReview(report);
    const processingFailed = report?.analysisOutcome === "invalid-response" || report?.analysisOutcome === "no-usable-photos";
    const conditionPending = !processingFailed && (report?.reviewStage === "identity" || report?.conditionStatus === "not-reviewed");
    const assessment = excluded || conditionPending || report?.conditionStatus === "not-required" ? undefined : report?.conditionAssessment;
    const hasCompanyGrades = Boolean(assessment && Object.hasOwn(assessment, "cgcGrade"));
    const conflict = report?.verdict === "conflicting-evidence";
    const identityConfirmed = report?.identityStatus === "confirmed" && !conflict &&
        (!listing.sourceFingerprint || report.sourceFingerprint === listing.sourceFingerprint);
    const slab = identityConfirmed && !excluded ? report?.slabLabel : undefined;
    const identity = identityConfirmed && report?.sourceFingerprint && report.sourceFingerprint === listing.sourceFingerprint
        ? report.resolvedIdentity?.filter(item => ["photo", "catalog"].includes(item.source)) ?? [] : [];
    const corrections = identity.filter(item => item.sellerCorrections.some(quote => {
        const differs = item.field === "set" ? differsFromSet : item.field === "name" ? differsFromName : null;
        if (!differs) return true;
        // A quote can include the entire title. Compare the claim itself when available.
        const claims = report?.observations.filter(o => o.field === item.field && o.source !== "photo" && o.evidence === quote) ?? [];
        return claims.length ? claims.some(o => differs(o.value, item.value)) : differs(quote, item.value);
    }));
    const correctedIdentity = corrections.length ? identity : [];
    const photographedCard = (["name", "number", "set", "finish", "edition"] as const).flatMap(field => {
        const fact = correctedIdentity.find(item => item.field === field);
        return fact ? [valueLabel(field, fact.value)] : [];
    }).join(" · ");
    const correctionFields = corrections.map(item => labels[item.field].toLowerCase());
    const correctionSummary = new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(correctionFields);
    const photoIdentification = corrections
        .map(item => `${labels[item.field]}: ${valueLabel(item.field, item.value)}`).join(" · ");
    const slabCard = slab && (["name", "number", "set"] as const).map(field =>
        report?.resolvedIdentity?.find(fact => fact.field === field && (fact.source === "photo" || fact.source === "catalog"))?.value);
    const displayTitle = slabCard?.every(Boolean) ? slabCard.join(" · ") : photographedCard || listing.title;
    // Editions only exist for the WOTC sets that were printed in more than one; elsewhere "Unlimited" says nothing.
    const slabPrinting = slab && [...(slab.edition !== "unlimited" || !slabCard?.[2] || isTwoEditionSet(slabCard[2]) ? [valueLabel("edition", slab.edition)] : []), valueLabel("finish", slab.finish)].join(" · ");
    // A pick's reason compares it with the other copies, so it waits for the finished search.
    const pickReason = provisional || !whyThisPick ? undefined : slab ? whyThisPick : conditionNote(whyThisPick, assessment?.condition);
    const told = assessment ? conditionNote(conditionSummary(assessment), assessment.condition) : "";
    const eligible = report ? report.eligibleForComparison === true && !conflict : false;
    const resolved = report?.resolvedQuestions ?? [];
    const answered = new Set(resolved.map(item => item.question));
    const remaining = report?.remainingQuestions ?? [...listing.reasons.filter(reason => !answered.has(reason)), ...(report?.warnings ?? [])];
    const questions = [...new Set(remaining)];
    const refine = questions.includes(editionQuestion) ? "edition" : questions.includes(finishQuestion) ? "finish" : null;
    const identifiedSet = identity.find(item => item.field === "set")?.value;
    const evidence = groupEvidence(report?.observations ?? []);
    const conflicts = evidence.filter(group => group.sources.some(source => source.relation === "conflicts"))
        .map(group => `${labels[group.field]} differs from your search: ${group.value}.`);
    const detailedCautions = summarizeQuestions([...conflicts, ...questions.filter(question => !conditionPending ||
        !["The card condition is not confirmed by the seller.", "Condition has not been reviewed yet."].includes(question))]);
    const graderConflict = evidence.find(group => group.field === "grader" && group.sources.some(source => source.relation === "conflicts"));
    const languageConflict = evidence.find(group => group.field === "language" && group.sources.some(source => source.relation === "conflicts"));
    const cautions = excluded ? [graderConflict ? `This is a ${/psa|professional sports/i.test(graderConflict.value) ? "PSA" : /cgc|certified guaranty/i.test(graderConflict.value) ? "CGC" : graderConflict.value}-graded card, outside your card-type filter.`
        : languageConflict ? `This card is in ${languageConflict.value}, outside your language selection.`
        : detailedCautions.find(text => !text.startsWith("Not shown in the listing")) ?? "This listing does not meet your selected card requirements."] : detailedCautions;
    const recommendationLabel = recommendation && slab ? (alternative ? gradedLabels[alternative] : "Best deal")
        : recommendation === "best-overall" ? "Best overall deal" : recommendation === "good-deal" ? "Good deal" : null;
    // A failed follow-up does not invalidate an unchanged, still-current deal decision.
    // Only the cheapest copy (or copies tied with it) wears the deal color; next and third stay calm.
    const crowned = recommendation === "best-overall" && (!alternative || alternative === "tie");
    const showBest = Boolean(report && eligible && !conditionPending && recommendationLabel && !review?.loading);
    const outcome = review?.loading ? { label: review.loadingMode === "initial" ? "Identifying the card…" : "Assessing condition…", tone: "running" }
        : excluded ? { label: "Excluded from your deals", tone: "neutral" }
                    : showBest ? provisional ? { label: PROVISIONAL_LABEL[slab ? "graded" : "raw"], tone: "neutral" } : { label: recommendationLabel!, tone: crowned ? "positive" : "supported" }
                        : !report && review?.state?.error ? { label: "Not checked yet", tone: "neutral" }
                            : !report && review?.state?.stopped ? { label: "Assessment stopped", tone: "neutral" }
                        : eligible ? null
                            : refine ? { label: `Choose ${refine === "edition" ? "an edition" : "a finish"} to compare`, tone: "running" }
                                : conditionPending && identityConfirmed ? null
                                : report ? { label: report.verdict === "likely-match" ? "Check the listing details" : "Some card details aren’t shown", tone: "neutral" }
                                    : null;
    const href = safeUrl(listing.url);
    const thumbnail = safeUrl(listing.image, true);
    const { urls: photos, captions, checked: checkedPhotos, identity: photoIdentity, places } = copyPhotos(listing, report, assessment, slab);
    const checkedIdentities = new Set(checkedPhotos.map(photo => photoIdentity(photo.url)));
    const inspectedCount = photos.filter(photo => checkedIdentities.has(photoIdentity(photo))).length;
    const openEvidencePhoto = (url: string, view = "all") => { setPhotoView(view); setPhotoRequest(previous => ({ url, requestId: (previous?.requestId ?? 0) + 1 })); };
    /** Seller photos behind a finding or an answer, in gallery order. */
    const photosFor = (indices: number[]) => {
        const { found, missing } = places(indices);
        return { found: found.map(place => ({ url: photos[place]!, index: place + 1 })), missing };
    };
    const evidencePhotos = (indices: number[], context: string, view = "all") => {
        const { found, missing } = photosFor(indices);
        return found.length || missing ? <div className={styles.findingEvidence}>{found.length > 0 && <div className={styles.findingPhotos} aria-label={`Photo evidence for ${context}`}>
            {found.slice(0, 3).map(photo => <button key={photo.url} type="button" onClick={() => openEvidencePhoto(photo.url, view)} aria-label={`Open seller photo ${photo.index} supporting ${context}`}>
                <img src={photo.url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" /></button>)}
            {found.length > 3 && <button type="button" className={styles.morePhotos} onClick={() => openEvidencePhoto(found[3]!.url, view)} aria-label={`Show ${found.length - 3} more photos for ${context}`}>+{found.length - 3}</button>}
        </div>}{missing && <p className={styles.photoUnavailable}>A referenced photo is no longer in this gallery.</p>}</div> : null;
    };
    const seller = report?.refreshedTerms?.seller !== undefined ? report.refreshedTerms.seller : listing.seller;
    const guarantee = report?.refreshedTerms?.authenticityGuarantee;
    const feedbackNote = sellerFeedbackNote(seller);
    /** One listing is open at a time. The one open before closes in the same moment. */
    const standAlone = () => {
        if (!openOne || framed) return;
        stoodAt.current = cardElement.current?.getBoundingClientRect().top ?? null;
        const before = openOne.current;
        openOne.current = closeForAnother;
        if (before !== closeForAnother) before?.current();
    };
    const forget = () => { if (openOne?.current === closeForAnother) openOne.current = null; };
    useEffect(() => { if (!expanded) forget(); }, [expanded]);
    useEffect(() => forget, []);
    const toggle = () => {
        if (onClose) { onClose(); return; }
        restoreFocus.current = expanded;
        heightBefore.current = cardElement.current?.offsetHeight ?? null;
        if (!expanded) {
            flightStart.current = thumbButton.current?.getBoundingClientRect() ?? null;
            setDetailsVisited(true);
            standAlone();
        }
        setExpanded(value => !value);
    };
    useBack(expanded && !framed, toggle, cardElement);
    // While a search still needs its eBay calls there is no loader; the rest of the photos come once it is over.
    const canLoad = Boolean(expanded && review?.onLoadDetails);
    useEffect(() => { if (canLoad) review?.onLoadDetails?.(); }, [canLoad, listing.id]);
    // The card eases from the size it had to the size it needs, so what lies below slides rather than jumps.
    useLayoutEffect(() => {
        const element = cardElement.current, before = heightBefore.current, stood = stoodAt.current;
        heightBefore.current = stoodAt.current = null;
        if (element && stood !== null) window.scrollBy({ top: element.getBoundingClientRect().top - stood, behavior: "instant" });
        // One that closes while it is still opening stops at once.
        opening.current?.cancel();
        if (!expanded) cancelAnimationFrame(arrivalFrame.current);
        if (!element || before === null) return;
        if (expanded) {
            // The button that opened it is gone. The card takes the focus, so Escape and Tab carry on from here.
            element.focus({ preventScroll: true });
            // Opened low on the screen, most of it would be out of sight: the page goes to it instead.
            if (element.getBoundingClientRect().top > innerHeight / 2) { flightStart.current = null; setArrivals(count => count + 1); return; }
        }
        if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        opening.current = element.animate([{ height: `${before}px`, overflow: "clip" }, { height: `${element.offsetHeight}px`, overflow: "clip" }], { duration: 380, easing: "cubic-bezier(.2,.7,.2,1)" });
    }, [expanded]);
    // Asked for from elsewhere on the page, it opens at its full size at once, so the page can go straight to it.
    useEffect(() => {
        if (openRequest === undefined || handledRequest.current === openRequest) return;
        handledRequest.current = openRequest;
        if (!expanded || onClose) standAlone();
        if (!expanded) { setDetailsVisited(true); setExpanded(true); }
        setArrivals(count => count + 1);
    }, [openRequest]);
    useEffect(() => {
        if (!arrivals) return;
        cardElement.current?.focus({ preventScroll: true });
        // A smooth scroll can't go past the end the page had at the last paint, so it waits for the open card's.
        arrivalFrame.current = requestAnimationFrame(() => { arrivalFrame.current = requestAnimationFrame(() =>
            cardElement.current?.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" })); });
        return () => cancelAnimationFrame(arrivalFrame.current);
    }, [arrivals]);
    // Opening the details flies the listing photo from the card into the gallery.
    useEffect(() => {
        if (!expanded || !thumbnail || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
        const from = flightStart.current;
        flightStart.current = null;
        let flying: HTMLElement | undefined;
        let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => {
            const stage = galleryBox.current?.querySelector<HTMLElement>("[data-photo-stage]");
            const to = stage?.getBoundingClientRect();
            if (!from || !stage || !to?.width || !to.height) return;
            const ghost = Object.assign(document.createElement("img"), { src: thumbnail, alt: "", className: styles.flight });
            Object.assign(ghost.style, { left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`, height: `${to.height}px` });
            document.body.append(ghost);
            flying = ghost;
            const timing = { duration: 560, easing: "cubic-bezier(.2,.7,.2,1)" };
            stage.animate([{ opacity: 0 }, { opacity: 0, offset: .7 }, { opacity: 1 }], timing);
            const flight = ghost.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})` },
                { transform: "none", opacity: 1, offset: .72 }, { transform: "none", opacity: 0 }], timing);
            flight.onfinish = flight.oncancel = () => ghost.remove();
        }); });
        return () => { cancelAnimationFrame(frame); flying?.remove(); };
    }, [expanded, thumbnail]);
    // The button shows only when a question can be answered; the opened listing says why it can't be yet.
    const canAsk = Boolean(onAsk && report?.sourceFingerprint) && !chatDisabled && review?.loading !== true;
    const askAboutCopy = () => {
        const focus = () => { questionField.current?.scrollIntoView({ behavior: "smooth", block: "center" }); questionField.current?.focus({ preventScroll: true }); };
        if (expanded) focus(); else { toggle(); setTimeout(focus, 60); }
    };
    const conditionLabel = assessment?.condition ? assessment.condition.replace(/-/g, " ").replace(/^./, letter => letter.toUpperCase()) : "Assessment unavailable";
    // Mint, the star and "Best deal" wait for the finished comparison; until then copies are only marked as passing.
    const topPick = showBest && crowned && !provisional;
    const dealBadge = showBest && slab ? outcome?.label : null;
    const badgeId = useId(), totalId = useId();
    // A finished pick explains itself against the whole field; its headline replaces the outcome strip and badge.
    const explained = showBest && !provisional && explanation ? explanation : undefined;
    const headlineCount = explained && /^(.*) of ([\d,]+ cop(?:y|ies) checked)$/.exec(explained.headline);
    // Corners, edges, surface and centering as scorecard rows; front and back become photo views instead.
    const scorecard = conditionAreas(assessment);
    const side = (area: "front" | "back") => photosFor([...new Set(assessment?.findings.filter(finding => finding.area === area).flatMap(finding => finding.photoIndices) ?? [])]).found.map(photo => photo.url);
    const photoViews: PhotoView[] = [{ key: "all", label: "All", urls: photos }, { key: "front", label: "Front", urls: side("front") }, { key: "back", label: "Back", urls: side("back") },
        ...scorecard.filter(finding => finding.area === photoView).map(finding => ({ key: finding.area, label: finding.area[0].toUpperCase() + finding.area.slice(1), urls: photosFor(finding.photoIndices).found.map(photo => photo.url) }))]
        .filter(option => option.key === "all" || option.urls.length > 0);
    const headlineId = useId();
    const shownBadge = explained ? null : dealBadge;
    const sellerLine = seller && <p className={styles.seller}>{seller.username || "eBay seller"}{seller.feedbackPercentage !== null ? ` · ${seller.feedbackPercentage}% positive` : ""}{seller.feedbackScore !== null ? ` · ${seller.feedbackScore.toLocaleString()}\u00a0feedback` : ""}</p>;
    const feedbackUrl = seller?.username ? `https://www.ebay.com/fdbk/feedback_profile/${encodeURIComponent(seller.username)}` : null;
    const arrives = arrivalText(listing.arrives, new Date()), certificate = slab && report?.certificate, certificateLink = certificate && certificateUrl(slab.grader, certificate.number);
    const link = (href: string, text: string) => <a href={href} target="_blank" rel="noopener noreferrer">{text} <span aria-hidden="true">↗</span></a>;
    const facts: [string, ReactNode][] = expanded ? [
        ...(arrives ? [["Arrives", arrives] as [string, ReactNode]] : []),
        ...(seller ? [["Seller", <>{feedbackUrl ? link(feedbackUrl, seller.username!) : "eBay seller"}
            {seller.feedbackPercentage !== null && <small>{seller.feedbackPercentage}% positive{seller.feedbackScore !== null && ` · ${seller.feedbackScore.toLocaleString()} feedback`}</small>}</>] as [string, ReactNode]] : []),
        ...(listing.returnDays !== undefined ? [["Returns", listing.returnDays ? `${listing.returnDays} days` : "Not accepted"] as [string, ReactNode]] : []),
        ...(guarantee ? [["Authenticity", "eBay Authenticity Guarantee"] as [string, ReactNode]] : []),
        ...(slab && certificate && certificateLink ? [[`${slab.grader} certificate`, link(certificateLink, certificate.number)] as [string, ReactNode]] : []),
    ] : [];
    // A seller who says what the card already shows is no surprise, so that is told plainly and without the warning color.
    const caution = slab ? null : sellerCaution(listing, report, assessment), sellerAgrees = Boolean(caution && caution !== SELLER_CREASE && assessment?.condition === sellerCeiling(listing.title, listing.condition));
    const sellerWarning = sellerAgrees ? null : caution, rowWarning = slab?.holderWarning ?? sellerWarning;
    const grades = PHOTO_GRADES_SHOWN && hasCompanyGrades && !slab ? [
        assessment?.grade != null && `PSA ${assessment.grade}`,
        assessment?.cgcGrade != null && `CGC ${assessment.cgcGrade}`,
    ].filter((grade): grade is string => typeof grade === "string") : [];
    const gradeLine = grades.length > 0 && <span className={styles.gradeLine}>
        <span>Our photo grade</span><span className={styles.gradePair}>{grades.map(text => <strong key={text}>{text}</strong>)}</span>
    </span>;
    if (compact && !expanded) {
        const condition = slab ? `${slab.grader} ${slab.grade}` : assessment?.condition ? conditionLabel : displayTitle;
        const beside = besideBestPick({ total: listing.total, assessment: slab ? undefined : assessment }, { total: pickTotal, assessment: slab ? undefined : pickAssessment });
        // A 1st Edition costs far more than an Unlimited copy, so its price looks wrong without the word.
        const own = editionOf(report), edition = own && pickEdition && own !== pickEdition ? own : null;
        return <article ref={cardElement} id={listingDomId(listing.id)} tabIndex={-1} className={styles.row}>
            <button type="button" ref={rowToggle} className={styles.rowButton} aria-expanded={false} onClick={toggle} aria-label={`Copy ${rank ?? ""}: ${condition}${edition ? `, ${edition}` : ""}${grades.length ? `, our photo grade ${grades.join(", ")}` : ""}${rowWarning ? `, ${rowWarning}` : ""}, ${listing.total === null ? "total unknown" : money(listing.total)}. Show details`}>
                {rank !== undefined && <span className={styles.rank} aria-hidden="true">{rank}</span>}
                <span className={styles.rowThumb}><Photo url={thumbnail} alt="" /></span>
                <span className={styles.rowName}>{slab ? <SlabLabel grader={slab.grader} grade={slab.grade} size="sm" /> : <><strong>{condition}</strong><ConditionMark condition={assessment?.condition} /></>}{gradeLine}</span>
                <span className={styles.rowNotes}>{(edition || beside) && <span>{[edition, beside].filter(Boolean).join(" · ")}</span>}{sellerAgrees && <span>The seller calls it {conditionLabel.toLowerCase()}.</span>}{rowWarning && <span className={styles.rowWarning}>{rowWarning}</span>}</span>
                <span className={styles.rowPrice}><strong>{listing.total === null ? "—" : money(listing.total)}</strong><span>with shipping</span></span>
                <svg className={styles.rowChevron} aria-hidden="true" width="18" height="18" viewBox="0 0 20 20"><path d="m5 8 5 5 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" /></svg>
            </button>
        </article>;
    }
    const badge = leading ? <p id={headlineId} className={styles.leadingBadge}><i aria-hidden="true" />Leading so far</p> : explained ? <p id={headlineId} className={topPick ? styles.bestBadge : styles.kind}>
        {topPick && <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="currentColor"><path d="M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5L3 8Z" /></svg>}
        <span>{topPick ? "Best pick" : headlineCount ? headlineCount[1] : explained.headline}</span>
    </p> : <p className={styles.kind}>{discovery ? "CURRENT LISTING" : "BUY IT NOW"}</p>;
    // The card's parts, laid out one way for the crowned pick and another for every other copy.
    const photo = <button ref={thumbButton} type="button" className={styles.photoButton} onClick={toggle} aria-expanded={expanded} aria-controls={panelId} aria-label={`View photos and details for ${displayTitle}`}>
        <Photo url={thumbnail} alt="" />
    </button>;
    const heading = <h3 id={titleId}>{expanded && slabCard?.every(Boolean) ? <span className={styles.openTitle}>{slabCard[0]} <small>{slabCard[2]} {slabCard[1]}</small></span>
        : expanded ? <span className={styles.openTitle}>{displayTitle}</span>
        : topPick || leading ? displayTitle
        : <button ref={rowToggle} type="button" className={styles.titleButton} onClick={toggle} aria-expanded={expanded} aria-controls={panelId}>{displayTitle}</button>}</h3>;
    const conditionLead = (explained || leading) && assessment?.condition && <><p className={styles.conditionHeadline}>{conditionLabel} <ConditionMark condition={assessment.condition} /></p>{gradeLine}</>;
    const slabFacts = slab && <dl className={styles.aiCondition}>
        <div><dt>Grade on label</dt><dd><SlabLabel grader={slab.grader} grade={slab.grade} size="sm" /></dd></div>
        <div><dt>Printing</dt><dd>{slabPrinting}</dd></div>
    </dl>;
    const sellerNotes = <>
        {photographedCard && <p className={styles.identityCorrection}>Photo identification differs from the listing’s {correctionSummary}.</p>}
        {/* The seller's eBay label is shown for reference only; condition comes from the photos. */}
        {!slab && !explained && !leading && <p className={styles.condition}><span className={styles.sellerListed}>Seller listed:</span> {listing.condition || "Not specified"}
            {assessment?.condition && !agreesWithSeller(listing.condition, assessment.condition) &&
                <span className={styles.conditionDiffers}> · Photos show {conditionLabel}</span>}</p>}
        {sellerAgrees && <p className={styles.sellerAgrees}>The seller calls it {conditionLabel.toLowerCase()}.</p>}
        {sellerWarning && <p className={styles.holderWarning}>
                <StatusIcon tone="warning" /> {sellerWarning}
            </p>}
    </>;
    const checkNotes = <>
        {slab?.holderWarning && <p className={styles.holderWarning}>
            <StatusIcon tone="warning" />
            {slab.holderWarning}
        </p>}
        {conditionPending && !excluded && <p className={review?.queued || review?.loading ? styles.conditionPending : styles.caption}>{review?.state?.error ? "Condition review could not finish. Saved evidence is retained." : review?.loading && review.loadingMode !== "initial" ? "Assessing condition…" : review?.queued ? "Condition analysis is pending." : "Condition has not been assessed yet."}</p>}
        {assessment && !explained && !leading && <ul className={styles.gradeChips} aria-label="AI assessment from seller photos">
            {PHOTO_GRADES_SHOWN && <li>Our photo grade{hasCompanyGrades && " PSA"} {assessment.grade ?? "—"}</li>}
            {PHOTO_GRADES_SHOWN && hasCompanyGrades && <li>CGC {assessment.cgcGrade ?? "—"}</li>}
            <li aria-label={`AI condition: ${conditionLabel}`}>{assessment.condition ? conditionLabel : "Condition not assessed"}</li>
        </ul>}
        {assessment && !explained && !leading && !(expanded && assessment.condition) && <p className={styles.caption}>{processingFailed || report?.conditionStatus === "failed"
            ? `Assessment unavailable — processing failed. ${told}`
            : assessment.condition === null ? `Assessment unavailable. ${told}`
            : told.split(/(?<=[.!?])\s+/)[0]}</p>}
        {showBest && pickReason && !explained && !expanded && <p className={styles.pickReason}><strong>Why this pick</strong>{pickReason}</p>}
        {!expanded && sellerLine}
        {slab && <div className={styles.sellerChecks}>
            {feedbackNote && <span className={styles.sellerWarning}><StatusIcon tone="warning" size={14} /> {feedbackNote}</span>}
            {!expanded && guarantee !== undefined && <span>{guarantee ? "eBay Authenticity Guarantee" : "No eBay authentication shown"}</span>}
            {!expanded && feedbackUrl && <a href={feedbackUrl} target="_blank" rel="noopener noreferrer">Seller feedback ↗</a>}
        </div>}
        {cautions.length > 0 && <ul className={`${styles.questions} ${conflict ? styles.conflictQuestions : ""}`}>{cautions.map(question => <li key={question}>{question}</li>)}</ul>}
        {refine && onRefineSearch && <button type="button" className={styles.refineButton} onClick={() => onRefineSearch(refine)}>Choose {refine} <span aria-hidden="true">↑</span></button>}
        {report && !eligible && !(conditionPending && identityConfirmed) && !cautions.length && <p className={styles.questions}>{report.photos.length ? "Some required listing details could not be confirmed. Check the evidence below." : "No usable photos were checked. Open eBay to inspect the card."}</p>}
        {!report && review?.state?.error && !review.loading && <p className={styles.error} role="alert"><StatusIcon tone="error" />{review.state.error}</p>}
        {!report && review?.state?.stopped && !review.loading && <p className={styles.caption}>The listing is retained. Continue the search to resume analysis.</p>}
    </>;
    const dealBadgeMark = shownBadge && <span id={badgeId} className={styles.dealBadge} role="status" aria-atomic="true">
        {topPick && <svg aria-hidden="true" width="14" height="14" viewBox="0 0 20 20" fill="currentColor">
            <path d="M10 1.5 12.6 7l6 .8-4.4 4.2 1.1 6-5.3-2.9L4.7 18l1.1-6-4.4-4.2 6-.8Z" />
        </svg>}
        {shownBadge}
    </span>;
    const total = <strong id={totalId} className={styles.total}>{listing.total === null ? "Total unknown" : money(listing.total)}</strong>;
    const breakdown = <span className={styles.breakdown}>{listing.shipping === 0 ? "Free shipping, before tax" : <>{money(listing.price)} + {listing.shipping === null ? "shipping not quoted" : `${money(listing.shipping)} shipping`}</>}</span>;
    const freeShipping = listing.shipping === 0, tax = <span className={styles.tax}>Before tax</span>;
    const ebayLink = href && <a className={topPick ? styles.primaryLink : styles.ebayLink} href={href} target="_blank" rel="noopener noreferrer">View on eBay <span aria-hidden="true">↗</span></a>;
    // The closed card gives only the reasons to buy; condition and grade stay beside the photo, and wear is told in the opened listing.
    // One reason reads by itself, so only a list of them shows a heading.
    const why = explained && topPick && explained.reasons.length > 0 && <section className={styles.why} aria-labelledby={`${headlineId}-why`}>
        <h4 id={`${headlineId}-why`} className={explained.reasons.length > 1 ? styles.whyHeading : styles.visuallyHidden}>Why this pick</h4>
        <p className={styles.visuallyHidden}>{explained.verdict}.</p>
        <ul className={styles.reasons}>{explained.reasons.map(reason => <li key={reason}><StatusIcon tone="deal" />{reason}</li>)}</ul>
    </section>;
    const asPick = (topPick || leading) && !expanded;
    const detailsLink = <button ref={asPick ? rowToggle : undefined} type="button" className={styles.detailsButton} aria-expanded={expanded} aria-controls={panelId} onClick={toggle}>Listing details
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 20 20"><path d="m5 8 5 5 5-5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" /></svg></button>;
    const askLink = canAsk && <button type="button" className={styles.askButton} onClick={askAboutCopy}>Ask a question</button>;
    const stopLink = review?.loading && <button type="button" className={styles.textButton} onClick={review.onStop}>Stop search</button>;
    // Keyed, so what was typed or answered stays when the two trade places.
    const findings = (assessment || showBest && pickReason && !explained) && <div key="findings" className={styles.findings} data-part="findings">
        {showBest && pickReason && !explained && <section className={styles.verdict}><h4>Why this pick</h4><p>{pickReason}</p></section>}
        {assessment && <ConditionReport condition={assessment.condition} summary={conditionSummary(assessment)} areas={scorecard} shown={photoView} onShow={({ area, photoIndices }) => { const first = photosFor(photoIndices).found[0]; if (first) openEvidencePhoto(first.url, area); }}
            photos={({ area, photoIndices }) => evidencePhotos(photoIndices, `${area} finding`, area)} />}
    </div>;
    const asks = onAsk && <CardQuestions key="asks" graded={report?.conditionStatus === "not-required"} editions={isTwoEditionSet(identifiedSet ?? "")} onAsk={onAsk} disabled={!canAsk} disabledReason={review?.loading ? "This copy's photos are being checked." : chatDisabledReason}
                        chats={chats ?? ownChats} chatKey={`${listing.id}:${listing.sourceFingerprint ?? report?.sourceFingerprint ?? ""}:${report?.checkedAt ?? ""}:${report?.mode ?? ""}`} renderPhotos={evidencePhotos} field={questionField} />;
    const outcomeLine = outcome && !shownBadge && !explained && !leading && <div className={`${styles.outcome} ${styles[outcome.tone]}`} role="status" aria-atomic="true">
        {review?.loading ? <span className={styles.spinner} aria-hidden="true" /> : showBest && outcome.tone === "positive" ? <StatusIcon tone="deal" /> : null}
        <span>{outcome.label}</span>
    </div>;
    return <article ref={cardElement} id={onClose ? undefined : listingDomId(listing.id)} tabIndex={-1} onKeyDown={event => {
        // An enlarged photo and a panel around the card close themselves.
        if (event.key !== "Escape" || !expanded || framed || event.defaultPrevented || (event.target as Element).closest("dialog")) return;
        event.preventDefault(); toggle();
    }} className={`${styles.card} ${topPick ? styles.best : leading ? styles.leading : ""} ${foil.sheen}`} data-reveal={reveal || undefined} data-play={reveal || undefined} data-expanded={expanded} data-framed={framed || undefined} data-why={explained ? true : undefined}
        data-pick={asPick || undefined} aria-labelledby={explained || leading ? `${headlineId} ${titleId} ${totalId}` : shownBadge ? `${badgeId} ${titleId} ${totalId}` : titleId}>
        {!framed && outcomeLine}
        <div ref={layout} className={styles.layout}>
        {expanded && <div className={styles.openHead}>{framed && outcomeLine}{badge}{!framed && <button type="button" className={styles.closeButton} onClick={toggle}>Close<span className={styles.visuallyHidden}> listing details</span>
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 20 20"><path d="m5 12 5-5 5 5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" fill="none" /></svg></button>}</div>}
        {asPick ? <div className={styles.pick} data-slab={slab ? true : undefined}>
            <div className={styles.pickBadge}>{dealBadgeMark || badge}</div>
            {photo}
            <div className={styles.pickCondition}>{conditionLead}{slabFacts}</div>
            <div className={styles.pickCost}><span className={styles.visuallyHidden}>Item + shipping</span>{total}{breakdown}{!freeShipping && tax}</div>
            <div className={styles.pickNotes}>{heading}{sellerNotes}{checkNotes}</div>
            {why}
            <div className={styles.pickActions}>{ebayLink}{detailsLink}{askLink}{stopLink}</div>
        </div> : <div className={styles.body}>
            {photo}
            <div className={styles.info}>
                {/* The crowned pick carries the screen's one mint accent: its Best pick badge. */}
                {!expanded && badge}
                {heading}
                {conditionLead}
                {sellerNotes}
                {slabFacts}
                {checkNotes}
            </div>
            <div className={styles.price} data-part="price">
                {dealBadgeMark}
                {/* Picks are ranked by the delivered price, so it leads. */}
                <span className={styles.totalLabel}>Item + shipping</span>
                {total}
                {breakdown}
                {!freeShipping && tax}
                {ebayLink}
            </div>
        </div>}
        {!expanded && !asPick && <div className={styles.actions}>{detailsLink}{askLink}{stopLink}</div>}
        {(expanded || detailsVisited) && <section id={panelId} className={styles.details} hidden={!expanded} aria-label={`Listing details for ${displayTitle}`}>
                <div className={styles.gallery} ref={galleryBox} data-part="photos">
                    <SellerPhotoGallery images={photos} captions={captions} title={displayTitle} loading={review?.detailsLoading} error={review?.detailsError} onRetry={review?.onLoadDetails} openPhoto={photoRequest} views={photoViews} activeView={photoView} onView={setPhotoView} />
                    {report && !review?.loading && review?.state?.error && <p className={styles.reviewNotice} role="status"><strong>Latest assessment</strong>{review.state.error}</p>}
                    {report && !review?.loading && review?.state?.stopped && <p className={styles.reviewNotice} role="status">The latest assessment was stopped. Your saved assessment is still shown.</p>}
                </div>
                <div className={styles.detailInfo}>
                    {facts.length > 0 && <dl className={styles.facts} data-part="facts">{facts.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>}
                    {askFirst ? [asks, findings] : [findings, asks]}
                </div>
            <div className={styles.detailFooter}>
                    {(report || listing.reasons.length > 0) && <details className={styles.evidenceDisclosure}>
                        <summary>Card details and sources</summary>
                        <p className={styles.evidenceIntro}>{report && `${inspectedCount}${listing.detailStatus === "refreshed" ? ` of ${photos.length}` : ""} seller ${inspectedCount === 1 ? "photo" : "photos"} checked${report.conditionStatus === "not-required" ? " for the card and grading label" : report.reviewStage === "condition" || report.mode === "deep" && !conditionPending ? " for condition" : " to identify the card"}. `}Price as of {time(listing.checkedAt)}.</p>
                        {slab && <p className={styles.evidenceIntro}>Grade on label in photo {slab.photoIndex} · {slab.grader} {slab.grade}{slab.text && <> · {slab.text}</>}</p>}
                        {slab && report?.certificate && <Certificate label={slab} cert={report.certificate} />}
                        {slab && !photographedCard && displayTitle !== listing.title && <p>Seller listed: {listing.title}</p>}
                        {photographedCard && <p>Identified in photos: {photoIdentification || photographedCard}. Seller listed: {listing.title}.</p>}
                        {report ? <>
                            <p className={styles.evidenceIntro}>{report.photos.length ? "The title, seller details and available photos were compared with your search. Use source links to inspect the evidence." : "No usable photos were inspected. The available listing details are shown below."}</p>
                            {evidence.length > 0 && <ul className={styles.evidenceGroups}>{evidence.map(group => <li key={`${group.field}-${group.value}`}>
                                <div className={styles.evidenceHeading}><strong>{labels[group.field]}</strong><span>{group.value}</span></div>
                                {group.sources.some(source => source.relation === "conflicts") ? <p className={styles.conflict}>Different from your search</p>
                                    : group.sources.every(source => source.supersededByPhoto) &&
                                        (group.field !== "set" || !identifiedSet || differsFromSet(group.value, identifiedSet)) ? <p className={styles.caption}>Seller detail corrected by photo evidence</p>
                                    : group.sources.some(source => source.relation === "inconclusive") && !group.sources.some(source => source.relation === "supports") ? <p className={styles.caption}>Not enough to confirm this detail</p> : null}
                                <details className={styles.sources}><summary>Sources</summary><ul className={styles.evidenceSources}>{group.sources.map((observation, index) => {
                                    const photoUrl = observation.source === "photo" ? checkedPhotos.find(photo => photo.index === observation.photoIndex)?.url : null;
                                    const galleryIndex = photoUrl ? photos.findIndex(photo => photoIdentity(photo) === photoIdentity(photoUrl)) + 1 : 0;
                                    return <li key={index}>
                                        {photoUrl && galleryIndex > 0 ? <button type="button" className={styles.sourceLink} onClick={() => openEvidencePhoto(photos[galleryIndex - 1]!)}>{sourceLabel(observation.source, galleryIndex)} <span aria-hidden="true">↗</span></button>
                                            : <span className={styles.sourceText}>{sourceLabel(observation.source, observation.photoIndex)}</span>}
                                        <p>{observation.evidence}</p>
                                    </li>;
                                })}</ul></details>
                            </li>)}</ul>}
                            {questions.length > 0 && <div className={styles.originalReasons}><h5>Remaining checks and cautions</h5><ul>{questions.map(question => <li key={question}>{question}</li>)}</ul></div>}
                        </> : <p className={styles.evidenceIntro}>{review?.loading ? "The photo check is in progress." : "The title and photos have not been checked yet."}</p>}
                    </details>}
                {/* A long condition report ends far from the button at the top. */}
                {assessment && <button type="button" className={styles.detailsButton} onClick={toggle}>Hide listing details<span aria-hidden="true">−</span></button>}
            </div>
        </section>}
        </div>
    </article>;
}
