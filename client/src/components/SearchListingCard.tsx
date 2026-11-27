import { useEffect, useId, useState } from "react";
import type { SearchListing } from "../../../shared/card-search.ts";
import type { IdentityField, IdentityObservation, ListingReview } from "../../../shared/listing-review.ts";
import { normalizedPhoto } from "../../../shared/listing-evidence.ts";
import { SellerPhotoGallery, sellerPhotoUrls } from "./SellerPhotoGallery.tsx";
import styles from "./SearchListingCard.module.css";

export type ReviewState = { result?: ListingReview; error?: string; stopped?: boolean };
export type ReviewControls = { state?: ReviewState; loading: boolean; disabled: boolean; onReview: () => void; onStop: () => void;
    onDeepReview?: () => void; onLoadDetails?: () => void; detailsLoading?: boolean; detailsError?: string; loadingMode?: "initial" | "deep" };
interface Props {
    listing: SearchListing;
    best?: boolean;
    discovery?: boolean;
    review?: ReviewControls;
    recommendation?: "lowest-total" | "cleaner-copy" | "highest-grade" | "reviewed-option" | "best-supported" | "lowest-candidate" | null;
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

export function SearchListingCard({ listing, best = false, discovery = false, review, recommendation = null, onRefineSearch }: Props) {
    const [expanded, setExpanded] = useState(false);
    const panelId = useId();
    const titleId = useId();
    const report = review?.state?.result;
    const assessment = report?.conditionAssessment;
    const conflict = report?.verdict === "conflicting-evidence";
    const eligible = report ? report.eligibleForComparison === true && !conflict : listing.match === "verified";
    const resolved = report?.resolvedQuestions ?? [];
    const answered = new Set(resolved.map(item => item.question));
    const remaining = report?.remainingQuestions ?? [...listing.reasons.filter(reason => !answered.has(reason)), ...(report?.warnings ?? [])];
    const questions = [...new Set(remaining)];
    const refine = questions.includes(editionQuestion) ? "edition" : questions.includes(finishQuestion) ? "finish" : null;
    const evidence = groupEvidence(report?.observations ?? []);
    const conflicts = evidence.filter(group => group.sources.some(source => source.relation === "conflicts"))
        .map(group => `${labels[group.field]} differs from your search: ${group.value}.`);
    const cautions = summarizeQuestions([...conflicts, ...questions]);
    const recommendationLabels = { "lowest-total": "Lowest reviewed total", "cleaner-copy": "Cleaner copy", "highest-grade": "Highest AI estimated grade", "reviewed-option": "Reviewed option", "best-supported": "Lowest total among checked matches" };
    const recommendationLabel = recommendation && recommendation !== "lowest-candidate" ? recommendationLabels[recommendation] : best ? "Lowest total among checked matches" : null;
    const showBest = Boolean(report && eligible && recommendationLabel && !review?.loading && !review?.state?.error && !review?.state?.stopped);
    const outcome = review?.loading ? { label: review.loadingMode === "deep" ? "Inspecting more photos…" : "Checking title and photos…", tone: "neutral" }
        : review?.state?.error ? { label: "Photo review unavailable", tone: "warning" }
            : review?.state?.stopped ? { label: "Review stopped", tone: "neutral" }
                : conflict ? { label: "Conflicting card details", tone: "error" }
                    : showBest ? { label: recommendationLabel!, tone: "positive" }
                        : eligible ? { label: "Matches the selected card", tone: "supported" }
                            : refine ? { label: `Choose ${refine === "edition" ? "an edition" : "a finish"} to compare`, tone: "warning" }
                                : report ? { label: report.verdict === "likely-match" ? "Card identified; offer details need checking" : "Card details need confirmation", tone: "warning" }
                                    : null;
    const href = safeUrl(listing.url);
    const thumbnail = safeUrl(listing.image, true);
    const checkedPhotos = report?.photos.flatMap(photo => {
        const url = safeUrl(photo.url, true); return url ? [{ ...photo, url }] : [];
    }) ?? [];
    const photos = sellerPhotoUrls([...(listing.images ?? []), ...checkedPhotos.map(photo => photo.url), ...(thumbnail ? [thumbnail] : [])]);
    const seller = listing.seller;
    const toggle = () => { if (!expanded) review?.onLoadDetails?.(); setExpanded(value => !value); };
    const conditionLabel = assessment?.condition ? assessment.condition.split("-").map(word => word[0].toUpperCase() + word.slice(1)).join(" ") : "Not enough photo detail";
    return <article className={`${styles.card} ${showBest ? styles.best : ""}`} aria-labelledby={titleId}>
        {outcome && <div className={`${styles.outcome} ${styles[outcome.tone]}`} role="status" aria-atomic="true">
            {review?.loading ? <span className={styles.spinner} aria-hidden="true" /> : showBest ? <span aria-hidden="true">✓</span> : null}
            <span>{outcome.label}</span>
        </div>}
        <div className={styles.body}>
            <button type="button" className={styles.photoButton} onClick={toggle} aria-expanded={expanded} aria-controls={panelId} aria-label={`View photos and details for ${listing.title}`}>
                <Photo url={thumbnail} alt="" />
            </button>
            <div className={styles.info}>
                <p className={styles.kind}>{discovery ? "CURRENT LISTING" : "BUY IT NOW"}</p>
                <h3 id={titleId}><button type="button" className={styles.titleButton} onClick={toggle} aria-expanded={expanded} aria-controls={panelId}>{listing.title}</button></h3>
                <p className={styles.condition}>{listing.condition || "Condition not specified"}</p>
                {assessment && <dl className={styles.aiCondition}>
                    <div><dt>AI condition</dt><dd>{conditionLabel}</dd></div>
                    <div><dt>AI estimated grade</dt><dd>{assessment.grade === null ? "Not enough photo detail" : `${assessment.grade}/10`}</dd></div>
                </dl>}
                {seller && <p className={styles.seller}>{seller.username || "eBay seller"}{seller.feedbackPercentage !== null ? ` · ${seller.feedbackPercentage}% positive` : ""}{seller.feedbackScore !== null ? ` (${seller.feedbackScore.toLocaleString()})` : ""}</p>}
                {cautions.length > 0 && <ul className={`${styles.questions} ${conflict ? styles.conflictQuestions : ""}`}>{cautions.map(question => <li key={question}>{question}</li>)}</ul>}
                {refine && onRefineSearch && <button type="button" className={styles.refineButton} onClick={() => onRefineSearch(refine)}>Choose {refine} <span aria-hidden="true">↑</span></button>}
                {report && !eligible && !cautions.length && <p className={styles.questions}>{report.photos.length ? "Some required card or offer details could not be confirmed. Check the evidence below." : "No usable photos were checked. Open eBay to inspect the card."}</p>}
                {review?.state?.error && !review.loading && <p className={styles.error} role="alert">{review.state.error}</p>}
                {review?.state?.stopped && !review.loading && <p className={styles.caption}>The search result is retained. You can run the photo review again.</p>}
            </div>
            <div className={styles.price}>
                <span className={styles.totalLabel}>Item + shipping</span>
                <strong className={styles.total}>{listing.total === null ? "Total unknown" : money(listing.total)}</strong>
                <span className={styles.breakdown}>{money(listing.price)} + {listing.shipping === 0 ? "free shipping" : listing.shipping === null ? "shipping unquoted" : `${money(listing.shipping)} shipping`}</span>
                <span className={styles.tax}>Before tax</span>
                {href && <a className={showBest ? styles.primaryLink : styles.ebayLink} href={href} target="_blank" rel="noopener noreferrer">View on eBay <span aria-hidden="true">↗</span></a>}
            </div>
        </div>
        <div className={styles.actions}>
            <button type="button" className={styles.detailsButton} aria-expanded={expanded} aria-controls={panelId} onClick={toggle}>{expanded ? "Hide listing details" : "View listing details"}<span aria-hidden="true">{expanded ? "−" : "+"}</span></button>
            {review && (review.loading ? <button type="button" className={styles.textButton} onClick={review.onStop}>Stop review</button>
                : !report && <button type="button" className={styles.textButton} disabled={review.disabled} onClick={review.onReview}>{review.state?.error || review.state?.stopped ? "Retry photo review" : "Check title & photos"}</button>)}
        </div>
        {expanded && <section id={panelId} className={styles.details} aria-label={`Listing details for ${listing.title}`}>
            <div className={styles.detailsGrid}>
                <div className={styles.gallery}>
                    <SellerPhotoGallery images={photos} title={listing.title} loading={review?.detailsLoading} error={review?.detailsError} onRetry={review?.onLoadDetails} />
                    {report && <p className={styles.caption}>{checkedPhotos.length} of {Math.max(report.availablePhotoCount ?? photos.length, photos.length)} seller photos inspected{report.mode === "deep" ? " in the deep dive" : " by AI"}.</p>}
                    {review?.onDeepReview && <div className={styles.deepDive}>
                        <button type="button" className={styles.deepButton} onClick={review.onDeepReview} disabled={review.disabled || review.loading || review.detailsLoading || !photos.length}>{review.loading && review.loadingMode === "deep" ? "Deep dive in progress…" : report?.mode === "deep" ? "Run deep dive again" : "Deep dive"}</button>
                        <p>Inspect more photos and explain condition.</p>
                    </div>}
                </div>
                <div className={styles.detailInfo}>
                    <h4>About this listing</h4>
                    <dl className={styles.facts}>
                        <div><dt>Seller-stated condition</dt><dd>{listing.condition || "Not specified"}</dd></div>
                        <div><dt>Seller</dt><dd>{seller?.username || "Not specified"}</dd></div>
                        <div><dt>Positive feedback</dt><dd>{seller?.feedbackPercentage == null ? "Not provided" : `${seller.feedbackPercentage}%${seller.feedbackScore == null ? "" : ` (${seller.feedbackScore.toLocaleString()} feedback)`}`}</dd></div>
                        <div><dt>Price checked</dt><dd>{time(listing.checkedAt)}</dd></div>
                        {report && <div><dt>Evidence checked</dt><dd>{time(report.checkedAt)}</dd></div>}
                    </dl>
                    {assessment && <section className={styles.conditionReport} aria-label="AI condition findings">
                        <h4>AI condition</h4><p>{assessment.summary}</p>
                        {assessment.findings.length > 0 && <ul>{assessment.findings.map((finding, index) => <li key={`${finding.area}-${index}`}><strong>{finding.area[0].toUpperCase() + finding.area.slice(1)}</strong><span>{finding.detail}</span>
                            {finding.photoIndices.length > 0 && <span className={styles.findingSources}>{finding.photoIndices.map(photoIndex => {
                                const photoUrl = checkedPhotos.find(photo => photo.index === photoIndex)?.url;
                                const galleryIndex = photoUrl ? photos.findIndex(photo => normalizedPhoto(photo) === normalizedPhoto(photoUrl)) + 1 : 0;
                                return photoUrl ? <a key={photoIndex} href={photoUrl} target="_blank" rel="noopener noreferrer">Photo {galleryIndex || photoIndex} ↗</a> : null;
                            })}</span>}
                        </li>)}</ul>}
                    </section>}
                    {(report || listing.reasons.length > 0) && <details className={styles.evidenceDisclosure}>
                        <summary>How this match was checked</summary>
                        {report ? <>
                            <p className={styles.evidenceIntro}>{report.photos.length ? "The title, seller details and available photos were compared with your search. Use source links to inspect the evidence." : "No usable photos were inspected. The available listing details are shown below."}</p>
                            {evidence.length > 0 && <ul className={styles.evidenceGroups}>{evidence.map(group => <li key={`${group.field}-${group.value}`}>
                                <div className={styles.evidenceHeading}><strong>{labels[group.field]}</strong><span>{group.value}</span></div>
                                {group.sources.some(source => source.relation === "conflicts") ? <p className={styles.conflict}>Different from your search</p>
                                    : group.sources.some(source => source.relation === "inconclusive") && !group.sources.some(source => source.relation === "supports") ? <p className={styles.caption}>Not enough to confirm this detail</p> : null}
                                <ul className={styles.evidenceSources}>{group.sources.map((observation, index) => {
                                    const photoUrl = observation.source === "photo" ? checkedPhotos.find(photo => photo.index === observation.photoIndex)?.url : null;
                                    const galleryIndex = photoUrl ? photos.findIndex(photo => normalizedPhoto(photo) === normalizedPhoto(photoUrl)) + 1 : 0;
                                    return <li key={index}>
                                        {photoUrl ? <a className={styles.sourceLink} href={photoUrl} target="_blank" rel="noopener noreferrer">{sourceLabel(observation.source, galleryIndex || observation.photoIndex)} <span aria-hidden="true">↗</span></a>
                                            : <span className={styles.sourceText}>{sourceLabel(observation.source, observation.photoIndex)}</span>}
                                        <p>{observation.evidence}</p>
                                    </li>;
                                })}</ul>
                            </li>)}</ul>}
                            {questions.length > 0 && <div className={styles.originalReasons}><h5>Remaining checks and cautions</h5><ul>{questions.map(question => <li key={question}>{question}</li>)}</ul></div>}
                        </> : <p className={styles.evidenceIntro}>{review?.loading ? "The photo check is in progress." : "The title and photos have not been reviewed by AI."}</p>}
                    </details>}
                </div>
            </div>
        </section>}
    </article>;
}
