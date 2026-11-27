import { useEffect, useId, useState } from "react";
import type { SearchListing } from "../../../shared/card-search.ts";
import type { IdentityField, ListingReview } from "../../../shared/listing-review.ts";
import styles from "./SearchListingCard.module.css";

export type ReviewState = { result?: ListingReview; error?: string; stopped?: boolean };
export type ReviewControls = { state?: ReviewState; loading: boolean; disabled: boolean; onReview: () => void; onStop: () => void };
interface Props {
    listing: SearchListing;
    best?: boolean;
    discovery?: boolean;
    review?: ReviewControls;
    recommendation?: "best-supported" | "lowest-candidate" | null;
}

const money = (value: number | null) => value === null ? "Not quoted" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
const time = (value: string) => new Date(value).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const labels: Record<IdentityField, string> = { name: "Card name", number: "Card number", set: "Set", language: "Language", finish: "Finish", edition: "Edition", year: "Year", grader: "Grader", grade: "Grade" };
const headings: Record<ListingReview["verdict"], string> = { "likely-match": "Identity supported by AI", "conflicting-evidence": "Conflicting evidence", unclear: "Some details remain uncertain" };
function safeUrl(value: string | null, photo = false) {
    if (!value) return null;
    try {
        const url = new URL(value);
        return url.protocol === "https:" && !url.username && !url.password && !url.port &&
            (photo ? /(^|\.)ebayimg\.com$/.test(url.hostname) : /(^|\.)ebay\.com$/.test(url.hostname)) ? url.href : null;
    } catch { return null; }
}
function sourceLabel(source: "photo" | "title" | "item-specifics", photoIndex: number | null, concise = false) {
    return source === "photo" ? `AI read in photo ${photoIndex ?? "—"}` : source === "title" ? concise ? "Stated in title" : "Listing title" : "Seller item specifics";
}

function Photo({ url, alt, className }: { url: string | null; alt: string; className?: string }) {
    const [failed, setFailed] = useState(false);
    useEffect(() => setFailed(false), [url]);
    return <div className={`${styles.photoFrame} ${className ?? ""}`}>{url && !failed
        ? <img src={url} alt={alt} loading="lazy" onError={() => setFailed(true)} />
        : <span>Photo unavailable</span>}</div>;
}

export function SearchListingCard({ listing, best = false, discovery = false, review, recommendation = null }: Props) {
    const [expanded, setExpanded] = useState(false);
    const [selectedUrl, setSelectedUrl] = useState<string | null>(null);
    const panelId = useId();
    const titleId = useId();
    const report = review?.state?.result;
    const conflict = report?.verdict === "conflicting-evidence";
    const unresolved = report && (report.verdict !== "likely-match" || report.eligibleForComparison === false);
    const showBest = best && !unresolved;
    const showSupported = recommendation === "best-supported" && report?.eligibleForComparison === true && !conflict;
    const showCandidate = recommendation === "lowest-candidate";
    const href = safeUrl(listing.url);
    const thumbnail = safeUrl(listing.image, true);
    const resolved = report?.resolvedQuestions ?? [];
    const answered = new Set(resolved.map(item => item.question));
    const remaining = report?.remainingQuestions ?? [...listing.reasons.filter(reason => !answered.has(reason)), ...(report?.warnings ?? [])];
    const questions = [...new Set(remaining)];
    const photos = report?.photos.length ? report.photos.flatMap(photo => {
        const url = safeUrl(photo.url, true); return url ? [{ ...photo, url }] : [];
    }) : thumbnail ? [{ index: 1, url: thumbnail }] : [];
    const selected = photos.find(photo => photo.url === selectedUrl) ?? photos[0];
    const seller = listing.seller;
    const toggle = () => setExpanded(value => !value);
    return <article className={`${styles.card} ${showBest ? styles.best : ""} ${showSupported ? styles.supported : ""}`} aria-labelledby={titleId}>
        {showBest && <div className={styles.bestLabel}><span aria-hidden="true">✓</span> Lowest total among checked matches</div>}
        {!showBest && showSupported && <div className={styles.supportedLabel}>Lowest total among AI-supported matches</div>}
        {!showBest && !showSupported && showCandidate && <div className={styles.candidateLabel}>Lowest-priced candidate · match still needs review</div>}
        <div className={styles.body}>
            <button type="button" className={styles.photoButton} onClick={toggle} aria-expanded={expanded} aria-controls={panelId} aria-label={`View photos and details for ${listing.title}`}>
                <Photo url={thumbnail} alt="" />
            </button>
            <div className={styles.info}>
                <p className={styles.kind}>{conflict ? "CONFLICTING EVIDENCE" : showSupported ? "AI-SUPPORTED MATCH" : listing.match === "verified" && !unresolved ? "MATCHING LISTING" : discovery ? "BROWSE LISTING" : "CANDIDATE"} · BUY IT NOW</p>
                <h3 id={titleId}><button type="button" className={styles.titleButton} onClick={toggle} aria-expanded={expanded} aria-controls={panelId}>{listing.title}</button></h3>
                <p className={styles.condition}>{listing.condition || "Condition not specified"}</p>
                {seller && <p className={styles.seller}>{seller.username || "eBay seller"}{seller.feedbackPercentage !== null ? ` · ${seller.feedbackPercentage}% positive` : ""}{seller.feedbackScore !== null ? ` (${seller.feedbackScore.toLocaleString()})` : ""}</p>}
                {resolved.length > 0 && <ul className={styles.answers} aria-label="Questions answered by listing evidence">{resolved.map((answer, index) => <li key={`${answer.field}-${index}`}><strong>{labels[answer.field]}: {answer.answer}</strong><span>{sourceLabel(answer.source, answer.photoIndex, true)}</span></li>)}</ul>}
                {questions.length > 0 && <ul className={styles.questions}>{questions.slice(0, 3).map(question => <li key={question}>{question}</li>)}{questions.length > 3 && <li>{questions.length - 3} more questions in listing details.</li>}</ul>}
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
            {review && <div className={styles.reviewAction}>
                {review.loading ? <><p className={styles.progress} role="status"><span className={styles.spinner} aria-hidden="true" />Checking title and up to 3 photos of this listing…</p><button type="button" className={styles.textButton} onClick={review.onStop}>Stop review</button></>
                    : report ? <p className={styles.reviewStatus} role="status">{headings[report.verdict]} · {report.photos.length ? "AI review complete" : "Listing check complete"}</p>
                        : <button type="button" className={styles.textButton} disabled={review.disabled} onClick={review.onReview}>Check title & photos</button>}
            </div>}
        </div>
        {review?.state?.error && !review.loading && <p className={styles.error} role="alert">{review.state.error}</p>}
        {review?.state?.stopped && !review.loading && <p className={styles.stopped} role="status">Review stopped. Prices are unchanged.</p>}
        {expanded && <section id={panelId} className={styles.details} aria-label={`Listing details for ${listing.title}`}>
            <div className={styles.detailsGrid}>
                <div className={styles.gallery}>
                    <Photo className={styles.largePhoto} url={selected?.url ?? null} alt={`Seller photo ${selected?.index ?? 1} for ${listing.title}`} />
                    {selected && <a className={styles.sourceLink} href={selected.url} target="_blank" rel="noopener noreferrer">Open seller photo {selected.index} <span aria-hidden="true">↗</span></a>}
                    {photos.length > 1 && <div className={styles.thumbnails} aria-label="Seller photos">{photos.map(photo => <button type="button" key={photo.url} aria-pressed={photo.url === selected?.url} aria-label={`Show seller photo ${photo.index}`} onClick={() => setSelectedUrl(photo.url)}><Photo url={photo.url} alt="" /><span>Photo {photo.index}</span></button>)}</div>}
                    <p className={styles.caption}>{report?.photos.length ? `${report.photos.length} seller ${report.photos.length === 1 ? "photo was" : "photos were"} inspected in this AI review. Open eBay for the full listing.` : report ? "Search-result photo. This review did not inspect usable photos; open eBay to check the current listing." : "Seller photo from eBay. Open eBay for the full photo gallery."}</p>
                </div>
                <div className={styles.detailInfo}>
                    <h4>Listing details</h4>
                    <dl className={styles.facts}>
                        <div><dt>Seller-stated condition</dt><dd>{listing.condition || "Not specified"}</dd></div>
                        <div><dt>Seller</dt><dd>{seller?.username || "Not specified"}</dd></div>
                        <div><dt>Positive feedback</dt><dd>{seller?.feedbackPercentage == null ? "Not provided" : `${seller.feedbackPercentage}%${seller.feedbackScore == null ? "" : ` (${seller.feedbackScore.toLocaleString()} feedback)`}`}</dd></div>
                        <div><dt>Price checked</dt><dd>{time(listing.checkedAt)}</dd></div>
                        {report && <div><dt>AI review completed</dt><dd>{time(report.checkedAt)}</dd></div>}
                    </dl>
                    {report ? <section className={styles.evidence} aria-label="AI listing review">
                        <h4>{headings[report.verdict]}</h4>
                        <p className={styles.summary}>{report.summary}</p>
                        {report.observations.length > 0 && <details className={styles.evidenceDisclosure} open>
                            <summary>Evidence and remaining questions</summary>
                            <ul>{report.observations.map((observation, index) => {
                                const photoUrl = observation.source === "photo" ? photos.find(photo => photo.index === observation.photoIndex)?.url : null;
                                return <li key={`${observation.field}-${observation.source}-${index}`}>
                                    <strong>{labels[observation.field]}: {observation.value}</strong>
                                    <span className={observation.relation === "conflicts" ? styles.conflict : styles.relation}>{observation.relation === "conflicts" ? "Conflicts with your search" : observation.relation === "supports" ? "Supports your search" : observation.relation === "inconclusive" ? "Incomplete detail" : "Observed detail"}</span>
                                    <p>{observation.evidence}</p>
                                    {photoUrl ? <a className={styles.sourceLink} href={photoUrl} target="_blank" rel="noopener noreferrer">Photo {observation.photoIndex} ↗</a> : <span className={styles.sourceText}>{sourceLabel(observation.source, observation.photoIndex)}</span>}
                                </li>;
                            })}</ul>
                        </details>}
                        {questions.length > 0 && <div className={styles.remaining}><h5>Still needs review</h5><ul>{questions.map(question => <li key={question}>{question}</li>)}</ul></div>}
                        <p className={styles.limitations}>{report.limitations}</p>
                    </section> : <p className={styles.caption}>{review?.loading ? "The AI review will appear here as soon as it finishes." : "The title and photos have not been reviewed by AI yet."}</p>}
                    {listing.reasons.length > 0 && <details className={styles.originalReasons}><summary>Original seller-data gaps</summary><ul>{listing.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul></details>}
                </div>
            </div>
        </section>}
    </article>;
}
