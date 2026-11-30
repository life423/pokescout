import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { SearchListing } from "../../../shared/card-search.ts";
import type { IdentityField, IdentityObservation, ListingReview, ListingReviewMode } from "../../../shared/listing-review.ts";
import type { ListingChatMessage, ListingChatResponse } from "../../../shared/listing-chat.ts";
import { SellerPhotoGallery, sellerPhotoIdentity, sellerPhotoUrls } from "./SellerPhotoGallery.tsx";
import styles from "./SearchListingCard.module.css";
import { sellerConditionClass } from "../../../shared/condition-wording.ts";
import { excludedReview } from "../search-workflow.ts";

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
    onAsk?: AskCardQuestion;
    chatDisabled?: boolean;
    chatDisabledReason?: string;
    onRefineSearch?: (field: "edition" | "finish") => void;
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
    "The photos may show more than one card; they do not establish which copy is for sale.": "The photos may show multiple cards; the copy for sale is unclear.",
    "Some photos are too unclear to establish the printing.": "The photos are too unclear to confirm the printing.",
    "The card condition is not confirmed by the seller.": "The seller has not specified the card’s condition.",
    "Delivery cost is not confirmed for your destination.": "Shipping cost needs confirmation.",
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
function groupEvidence(observations: IdentityObservation[]) {
    const groups = new Map<string, { field: IdentityField; value: string; sources: IdentityObservation[] }>();
    for (const observation of observations) {
        const value = valueLabel(observation.field, observation.value);
        const key = `${observation.field}:${value.trim().toLowerCase().replace(/\s+/g, " ")}`;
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
    return [...new Set([...other, ...(missing.size ? [`Still to confirm: ${[...missing].map(field => labels[field].toLowerCase()).join(", ")}.`] : [])])];
}
function Photo({ url, alt, className }: { url: string | null; alt: string; className?: string }) {
    const [failed, setFailed] = useState(false);
    useEffect(() => setFailed(false), [url]);
    return <div className={`${styles.photoFrame} ${className ?? ""}`}>{url && !failed
        ? <img src={url} alt={alt} loading="lazy" onError={() => setFailed(true)} />
        : <span>Photo unavailable</span>}</div>;
}

function CardQuestions({ onAsk, disabled, disabledReason, resetKey, renderPhotos }: { onAsk: AskCardQuestion; disabled: boolean;
    disabledReason?: string; resetKey: string; renderPhotos: (indices: number[], context: string) => ReactNode }) {
    const [question, setQuestion] = useState("");
    const [messages, setMessages] = useState<(CardQuestionMessage & { photoIndices?: number[] })[]>([]);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState("");
    const sequence = useRef(0);
    const fieldId = useId();
    useEffect(() => {
        sequence.current++; setMessages([]); setQuestion(""); setPending(false); setError("");
        return () => { sequence.current++; };
    }, [resetKey]);
    async function ask(event: FormEvent) {
        event.preventDefault();
        const text = question.trim();
        if (!text || disabled || pending) return;
        const current = ++sequence.current;
        const history = messages.slice(-8).map(({ role, text: message }) => ({ role, text: message }));
        setMessages(previous => [...previous, { role: "user", text }].slice(-12) as typeof previous);
        setQuestion(""); setError(""); setPending(true);
        try {
            const reply = await onAsk(text, history);
            if (current !== sequence.current) return;
            if (typeof reply.answer !== "string" || !reply.answer.trim()) throw new Error("The answer was empty. Try asking again.");
            const photoIndices = Array.isArray(reply.photoIndices) ? [...new Set(reply.photoIndices.filter(index => Number.isInteger(index) && index > 0))] : [];
            setMessages(previous => [...previous, { role: "assistant", text: reply.answer, photoIndices }].slice(-12) as typeof previous);
        } catch (cause) {
            if (current !== sequence.current) return;
            setMessages(previous => previous.slice(0, -1)); setQuestion(text);
            setError(cause instanceof Error ? cause.message : "The answer could not load. Please try again.");
        } finally { if (current === sequence.current) setPending(false); }
    }
    return <details className={styles.chatDisclosure}>
        <summary>Ask about this card</summary>
        <div className={styles.chatBody}>
            <p className={styles.chatIntro}>Ask about visible wear, the printing, or what the photos show.</p>
            {messages.length > 0 && <div className={styles.conversation} role="log" aria-live="polite" aria-relevant="additions">{messages.map((message, index) => <div key={index} className={message.role === "user" ? styles.userMessage : styles.answerMessage}>
                <strong>{message.role === "user" ? "You" : "Card assistant"}</strong><p>{message.text}</p>
                {message.photoIndices?.length ? renderPhotos(message.photoIndices, "answer") : null}
            </div>)}</div>}
            {pending && <p className={styles.chatPending} role="status"><span className={styles.spinner} aria-hidden="true" />Checking the saved listing evidence…</p>}
            {error && <p className={styles.error} role="alert">{error}</p>}
            {disabled && <p className={styles.caption}>{disabledReason || "Assess this listing to ask about its photos and condition."}</p>}
            <form className={styles.questionForm} onSubmit={event => void ask(event)} aria-busy={pending}>
                <label htmlFor={fieldId}>Your question</label>
                <textarea id={fieldId} value={question} onChange={event => setQuestion(event.target.value)} rows={2} maxLength={500} placeholder="What wear is visible on the corners?" disabled={disabled || pending} />
                <button type="submit" disabled={disabled || pending || !question.trim()}>{pending ? "Answering…" : "Ask"}</button>
            </form>
        </div>
    </details>;
}

export function SearchListingCard({ listing, discovery = false, review, recommendation = null, whyThisPick, onAsk, chatDisabled = false, chatDisabledReason, onRefineSearch }: Props) {
    const [expanded, setExpanded] = useState(false);
    const [detailsVisited, setDetailsVisited] = useState(false);
    const [photoRequest, setPhotoRequest] = useState<{ url: string; requestId: number } | null>(null);
    const panelId = useId();
    const titleId = useId();
    const report = review?.state?.result;
    const excluded = excludedReview(report);
    const screenedOut = report?.conditionScreening?.decision === "outside-requested-condition";
    const processingFailed = report?.analysisOutcome === "invalid-response" || report?.analysisOutcome === "no-usable-photos";
    const conditionPending = !processingFailed && (report?.reviewStage === "identity" || report?.conditionStatus === "not-reviewed" || report?.mode === "screen");
    const assessment = excluded || conditionPending || report?.conditionStatus === "not-required" ? undefined : report?.conditionAssessment;
    const hasCompanyEstimates = Boolean(assessment && Object.hasOwn(assessment, "cgcGrade"));
    const conflict = report?.verdict === "conflicting-evidence";
    const identityConfirmed = report?.identityStatus === "confirmed" && !conflict &&
        (!listing.sourceFingerprint || report.sourceFingerprint === listing.sourceFingerprint);
    const correctedIdentity = identityConfirmed && report?.sourceFingerprint && report.sourceFingerprint === listing.sourceFingerprint && report.resolvedIdentity?.some(item => ["photo", "catalog"].includes(item.source) && item.sellerCorrections.length)
        ? report.resolvedIdentity : [];
    const photographedCard = (["name", "number", "set", "finish", "edition"] as const).flatMap(field => {
        const fact = correctedIdentity.find(item => item.field === field && ["photo", "catalog"].includes(item.source));
        return fact ? [valueLabel(field, fact.value)] : [];
    }).join(" · ");
    const correctionFields = correctedIdentity.filter(item => ["photo", "catalog"].includes(item.source) && item.sellerCorrections.length).map(item => labels[item.field].toLowerCase());
    const correctionSummary = new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(correctionFields);
    const photoIdentification = correctedIdentity.filter(item => ["photo", "catalog"].includes(item.source) && item.sellerCorrections.length)
        .map(item => `${labels[item.field]}: ${valueLabel(item.field, item.value)}`).join(" · ");
    const displayTitle = photographedCard || listing.title;
    const eligible = report ? report.eligibleForComparison === true && !conflict : false;
    const resolved = report?.resolvedQuestions ?? [];
    const answered = new Set(resolved.map(item => item.question));
    const remaining = report?.remainingQuestions ?? [...listing.reasons.filter(reason => !answered.has(reason)), ...(report?.warnings ?? [])];
    const questions = [...new Set(remaining)];
    const refine = questions.includes(editionQuestion) ? "edition" : questions.includes(finishQuestion) ? "finish" : null;
    const evidence = groupEvidence(report?.observations ?? []);
    const conflicts = evidence.filter(group => group.sources.some(source => source.relation === "conflicts"))
        .map(group => `${labels[group.field]} differs from your search: ${group.value}.`);
    const detailedCautions = summarizeQuestions([...conflicts, ...questions.filter(question => !conditionPending ||
        !["The card condition is not confirmed by the seller.", "Condition has not been reviewed yet."].includes(question))]);
    const graderConflict = evidence.find(group => group.field === "grader" && group.sources.some(source => source.relation === "conflicts"));
    const languageConflict = evidence.find(group => group.field === "language" && group.sources.some(source => source.relation === "conflicts"));
    const cautions = excluded ? [graderConflict ? `This is a ${/psa|professional sports/i.test(graderConflict.value) ? "PSA" : /cgc|certified guaranty/i.test(graderConflict.value) ? "CGC" : graderConflict.value}-graded card, outside your card-type filter.`
        : languageConflict ? `This card is in ${languageConflict.value}, outside your language selection.`
        : screenedOut ? "The assessed condition is outside your selected condition."
        : detailedCautions.find(text => !text.startsWith("Still to confirm")) ?? "This listing does not meet your selected card requirements."] : detailedCautions;
    const recommendationLabel = recommendation === "best-overall" ? "Best overall deal" : recommendation === "good-deal" ? "Good deal" : null;
    // A failed follow-up does not invalidate an unchanged, still-current deal decision.
    const showBest = Boolean(report && eligible && !conditionPending && recommendationLabel && !review?.loading);
    const outcome = review?.loading ? { label: review.loadingMode === "initial" ? "Identifying the card…" : "Assessing condition…", tone: "running" }
        : excluded ? { label: "Excluded from your deals", tone: "neutral" }
                    : showBest ? { label: recommendationLabel!, tone: recommendation === "best-overall" ? "positive" : "supported" }
                        : !report && review?.state?.error ? { label: "Not checked yet", tone: "neutral" }
                            : !report && review?.state?.stopped ? { label: "Assessment stopped", tone: "neutral" }
                        : eligible ? null
                            : refine ? { label: `Choose ${refine === "edition" ? "an edition" : "a finish"} to compare`, tone: "running" }
                                : screenedOut ? { label: "Outside your condition filter", tone: "neutral" }
                                : conditionPending && identityConfirmed ? null
                                : report ? { label: report.verdict === "likely-match" ? "Listing details need checking" : "Card details need confirmation", tone: "neutral" }
                                    : null;
    const href = safeUrl(listing.url);
    const thumbnail = safeUrl(listing.image, true);
    const checkedPhotos = report?.photos.flatMap(photo => {
        const url = safeUrl(photo.url, true); return url ? [{ ...photo, url }] : [];
    }) ?? [];
    const aliases = report?.sourceFingerprint && report.sourceFingerprint === listing.sourceFingerprint ? report.duplicatePhotos ?? [] : [];
    const photoIdentity = (url: string) => sellerPhotoIdentity(url, aliases);
    const photos = sellerPhotoUrls([...(listing.images ?? []), ...checkedPhotos.filter(photo => report?.sourceFingerprint === listing.sourceFingerprint).map(photo => photo.url), ...(thumbnail ? [thumbnail] : [])], aliases);
    const checkedIdentities = new Set(checkedPhotos.filter(photo => !report?.conditionScreening ||
        report.conditionScreening.inspectedPhotoIndices.includes(photo.index)).map(photo => photoIdentity(photo.url)));
    const inspectedCount = photos.filter(photo => checkedIdentities.has(photoIdentity(photo))).length;
    const openEvidencePhoto = (url: string) => setPhotoRequest(previous => ({ url, requestId: (previous?.requestId ?? 0) + 1 }));
    const evidencePhotos = (indices: number[], context: string) => {
        const sources = new Map<string, { url: string; index: number }>();
        let missing = false;
        for (const photoIndex of indices) {
            const source = checkedPhotos.find(photo => photo.index === photoIndex);
            if (!source) { missing = true; continue; }
            const index = photos.findIndex(photo => photoIdentity(photo) === photoIdentity(source.url));
            if (index >= 0) sources.set(photoIdentity(source.url), { url: photos[index], index: index + 1 });
            else missing = true;
        }
        return sources.size || missing ? <div className={styles.findingEvidence}>{sources.size > 0 && <div className={styles.findingPhotos} aria-label={`Photo evidence for ${context}`}>{[...sources.values()].map(photo => <button key={photo.url} type="button" onClick={() => openEvidencePhoto(photo.url)} aria-label={`Open seller photo ${photo.index} supporting ${context}`}>
            <span>Photo {photo.index}</span>
        </button>)}</div>}{missing && <p className={styles.photoUnavailable}>A referenced photo is no longer in this gallery.</p>}</div> : null;
    };
    const seller = listing.seller;
    const toggle = () => { if (!expanded) { setDetailsVisited(true); review?.onLoadDetails?.(); } setExpanded(value => !value); };
    const conditionLabel = assessment?.condition ? assessment.condition.split("-").map(word => word[0].toUpperCase() + word.slice(1)).join(" ") : "Assessment unavailable";
    const topPick = showBest && recommendation === "best-overall";
    return <article className={`${styles.card} ${topPick ? styles.best : ""}`} aria-labelledby={titleId}>
        {outcome && <div className={`${styles.outcome} ${styles[outcome.tone]}`} role="status" aria-atomic="true">
            {review?.loading ? <span className={styles.spinner} aria-hidden="true" /> : showBest ? <span aria-hidden="true">✓</span> : null}
            <span>{outcome.label}</span>
        </div>}
        <div className={styles.body}>
            <button type="button" className={styles.photoButton} onClick={toggle} aria-expanded={expanded} aria-controls={panelId} aria-label={`View photos and details for ${displayTitle}`}>
                <Photo url={thumbnail} alt="" />
            </button>
            <div className={styles.info}>
                <p className={styles.kind}>{discovery ? "CURRENT LISTING" : "BUY IT NOW"}</p>
                <h3 id={titleId}><button type="button" className={styles.titleButton} onClick={toggle} aria-expanded={expanded} aria-controls={panelId}>{displayTitle}</button></h3>
                {photographedCard && <p className={styles.identityCorrection}>Photo identification differs from the listing’s {correctionSummary}.</p>}
                {/* The seller's eBay label is shown for reference only; condition comes from the photos. */}
                <p className={styles.condition}><span className={styles.sellerListed}>Seller listed:</span> {listing.condition || "Not specified"}
                    {assessment?.condition && sellerConditionClass(listing.condition) && sellerConditionClass(listing.condition) !== assessment.condition &&
                        <span className={styles.conditionDiffers}> · Photos show {conditionLabel}</span>}</p>
                {conditionPending && !excluded && <p className={review?.queued || review?.loading ? styles.conditionPending : styles.caption}>{review?.state?.error ? "Condition review could not finish. Saved evidence is retained." : review?.loading && review.loadingMode !== "initial" ? "Assessing condition…" : review?.queued ? "Condition analysis is pending." : "Condition has not been assessed yet."}</p>}
                {assessment && <dl className={styles.aiCondition}>
                    <div><dt>Condition</dt><dd>{conditionLabel}</dd></div>
                    <div><dt>{hasCompanyEstimates ? "Estimated PSA grade" : "Estimated grade"}</dt><dd>{assessment.grade === null ? "Not assessed" : `${assessment.grade}/10`}</dd></div>
                    {hasCompanyEstimates && <div><dt>Estimated CGC grade</dt><dd>{assessment.cgcGrade == null ? "Not assessed" : `${assessment.cgcGrade}/10`}</dd></div>}
                </dl>}
                {assessment && <p className={styles.caption}>{processingFailed || report?.conditionStatus === "failed"
                    ? `Assessment unavailable — processing failed. ${assessment.summary}`
                    : assessment.condition === null ? `Assessment unavailable. ${assessment.summary}`
                    : `Assessment confidence: ${assessment.confidence}.`}</p>}
                {showBest && whyThisPick && <p className={styles.pickReason}><strong>Why this pick</strong>{whyThisPick}</p>}
                {seller && <p className={styles.seller}>{seller.username || "eBay seller"}{seller.feedbackPercentage !== null ? ` · ${seller.feedbackPercentage}% positive` : ""}{seller.feedbackScore !== null ? ` (${seller.feedbackScore.toLocaleString()})` : ""}</p>}
                {cautions.length > 0 && <ul className={`${styles.questions} ${conflict ? styles.conflictQuestions : ""}`}>{cautions.map(question => <li key={question}>{question}</li>)}</ul>}
                {refine && onRefineSearch && <button type="button" className={styles.refineButton} onClick={() => onRefineSearch(refine)}>Choose {refine} <span aria-hidden="true">↑</span></button>}
                {report && !eligible && !(conditionPending && identityConfirmed) && !cautions.length && <p className={styles.questions}>{report.photos.length ? "Some required listing details could not be confirmed. Check the evidence below." : "No usable photos were checked. Open eBay to inspect the card."}</p>}
                {!report && review?.state?.error && !review.loading && <p className={styles.error} role="alert">{review.state.error}</p>}
                {!report && review?.state?.stopped && !review.loading && <p className={styles.caption}>The listing is retained. Continue the search to resume analysis.</p>}
            </div>
            <div className={styles.price}>
                <span className={styles.totalLabel}>Item + shipping</span>
                <strong className={styles.total}>{listing.total === null ? "Total unknown" : money(listing.total)}</strong>
                <span className={styles.breakdown}>{money(listing.price)} + {listing.shipping === 0 ? "free shipping" : listing.shipping === null ? "shipping unquoted" : `${money(listing.shipping)} shipping`}</span>
                <span className={styles.tax}>Before tax</span>
                {href && <a className={topPick ? styles.primaryLink : styles.ebayLink} href={href} target="_blank" rel="noopener noreferrer">View on eBay <span aria-hidden="true">↗</span></a>}
            </div>
        </div>
        <div className={styles.actions}>
            <button type="button" className={styles.detailsButton} aria-expanded={expanded} aria-controls={panelId} onClick={toggle}>{expanded ? "Hide listing details" : "View listing details"}<span aria-hidden="true">{expanded ? "−" : "+"}</span></button>
            {review?.loading && <button type="button" className={styles.textButton} onClick={review.onStop}>Stop search</button>}
        </div>
        {(expanded || detailsVisited) && <section id={panelId} className={styles.details} hidden={!expanded} aria-label={`Listing details for ${displayTitle}`}>
            <header className={styles.detailHeader}>
                <div><span className={styles.totalLabel}>Item + shipping · before tax</span><strong className={styles.total}>{listing.total === null ? "Total unknown" : money(listing.total)}</strong><p className={styles.breakdown}>{money(listing.price)} + {listing.shipping === null ? "shipping unknown" : listing.shipping === 0 ? "free shipping" : `${money(listing.shipping)} shipping`}</p><p>{conditionLabel}</p></div>
                {assessment && <dl className={styles.gradeStats}><div><dt>PSA-style estimate</dt><dd>{assessment.grade ?? "—"}<small>/10</small></dd></div><div><dt>CGC-style estimate</dt><dd>{assessment.cgcGrade ?? "—"}<small>/10</small></dd></div></dl>}
                <div className={styles.detailSeller}><span>{seller?.username || "eBay seller"}</span>{seller?.feedbackPercentage != null && <span>{seller.feedbackPercentage}% positive</span>}{href && <a href={href} target="_blank" rel="noopener noreferrer">View on eBay ↗</a>}</div>
                <p className={styles.checkedLine}>{!report || time(report.checkedAt) === time(listing.checkedAt) ? `Checked ${time(listing.checkedAt)}` : `Price checked ${time(listing.checkedAt)} · Evidence checked ${time(report.checkedAt)}`}</p>
            </header>
            <div className={`${styles.detailsGrid} ${!assessment ? styles.compactDetails : ""}`}>
                <div className={styles.gallery}>
                    <SellerPhotoGallery images={photos} title={displayTitle} loading={review?.detailsLoading} error={review?.detailsError} onRetry={review?.onLoadDetails} openPhoto={photoRequest} />
                    {report && <p className={styles.caption}>{inspectedCount}{listing.detailStatus === "refreshed" ? ` of ${photos.length}` : ""} seller {inspectedCount === 1 ? "photo" : "photos"} inspected{report.reviewStage === "condition" || report.mode === "deep" && !conditionPending ? " for condition" : " to identify the card"}.</p>}
                    {report && !review?.loading && review?.state?.error && <p className={styles.reviewNotice} role="status"><strong>Latest assessment</strong>{review.state.error}</p>}
                    {report && !review?.loading && review?.state?.stopped && <p className={styles.reviewNotice} role="status">The latest assessment was stopped. Your saved assessment is still shown.</p>}
                </div>
                <div className={styles.detailInfo}>
                    {assessment && <section className={styles.conditionReport} aria-label="Condition findings">
                        <h4>Condition</h4><p>{assessment.summary.split(/(?<=[.!?])\s+/).filter(sentence => !/glare|reflection/i.test(sentence)).slice(0, 1).join(" ")}</p>{assessment.findings.some(finding => finding.severity === "none-visible") && <p className={styles.caption}>No issues seen: {[...new Set(assessment.findings.filter(finding => finding.severity === "none-visible").map(finding => finding.area))].join(", ")}.</p>}
                        {assessment.findings.length > 0 && <ul>{assessment.findings.filter(finding => finding.severity !== "none-visible" && (finding.severity !== "unassessable" || ["front", "back"].includes(finding.area) && !assessment.findings.some(other => other.area === finding.area && other.severity !== "unassessable"))).map((finding, index) => <li key={`${finding.area}-${index}`}><div className={styles.findingText}><strong>{finding.area[0].toUpperCase() + finding.area.slice(1)}</strong><p>{finding.severity === "unassessable" ? `The ${finding.area} could not be seen clearly in any photo.` : finding.detail.split(/(?<=[.!?])\s+/).filter(sentence => !/glare|reflection/i.test(sentence)).join(" ")}</p></div>
                            {evidencePhotos(finding.photoIndices, `${finding.area} finding`)}
                        </li>)}</ul>}
                    </section>}
                </div>
            </div>
            <div className={styles.detailBottom}>
                    {onAsk && <CardQuestions onAsk={onAsk} disabled={chatDisabled || review?.loading === true || !report?.sourceFingerprint} disabledReason={review?.loading ? "The card assessment is in progress." : chatDisabledReason}
                        resetKey={`${listing.id}:${listing.sourceFingerprint ?? report?.sourceFingerprint ?? ""}:${report?.checkedAt ?? ""}:${report?.mode ?? ""}`} renderPhotos={evidencePhotos} />}
                    {(report || listing.reasons.length > 0) && <details className={styles.evidenceDisclosure}>
                        <summary>Card details and sources</summary>
                        {photographedCard && <p>Identified in photos: {photoIdentification || photographedCard}. Seller listed: {listing.title}.</p>}
                        {report ? <>
                            <p className={styles.evidenceIntro}>{report.photos.length ? "The title, seller details and available photos were compared with your search. Use source links to inspect the evidence." : "No usable photos were inspected. The available listing details are shown below."}</p>
                            {evidence.length > 0 && <ul className={styles.evidenceGroups}>{evidence.map(group => <li key={`${group.field}-${group.value}`}>
                                <div className={styles.evidenceHeading}><strong>{labels[group.field]}</strong><span>{group.value}</span></div>
                                {group.sources.some(source => source.relation === "conflicts") ? <p className={styles.conflict}>Different from your search</p>
                                    : group.sources.every(source => source.supersededByPhoto) ? <p className={styles.caption}>Seller detail corrected by photo evidence</p>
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
            </div>
        </section>}
    </article>;
}
