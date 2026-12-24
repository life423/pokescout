import { FLIP_STAGES, type FlipProgress } from "../../../../shared/flips.ts";
import { usePhone } from "../../phone.ts";
import styles from "./Flips.module.css";

/** `null` progress: it has only just started. */
export type BarState = { state: "running"; progress: FlipProgress | null; stopping: boolean } | { state: "stopped"; error?: boolean };

const count = (amount: number, one: string) => `${amount.toLocaleString("en-US")} ${one}${amount === 1 ? "" : "s"}`;

/** What the search is doing, in a few words, and the numbers so far with the moving one last. */
function describe(progress: FlipProgress | null, phone: boolean): { title: string; counts: string[]; share: number } {
    if (!progress?.cards) return { title: "Finding the cards", counts: ["Looking them up by set and name"], share: 0 };
    const { stage, cards, read, listings, toPrice, priced, underLimit, toCheck, checked } = progress, known = count(cards, "card");
    if (stage === "listings") return { title: phone ? "Reading eBay" : "Reading what's for sale on eBay", counts: [...listings ? [count(listings, "listing")] : [], `${read} of ${known}`], share: read / cards };
    // The first price is the slow one, and the cards are priced side by side, so nothing moves until then.
    if (stage === "prices" && toPrice && !priced) return { title: phone ? "Reading past sales" : "Reading past sales of the likeliest cards", counts: [phone ? "Can take 30 sec" : "Can take 30 seconds", `0 of ${toPrice} priced`], share: 0 };
    if (stage === "prices") return { title: phone ? "Pricing cards" : "Pricing the likeliest cards", counts: [known, `${priced} of ${toPrice} priced`], share: toPrice ? priced / toPrice : 1 };
    if (!toCheck) return { title: phone ? "Reading listings" : "Reading sellers' listings", counts: [known, `${toPrice} priced`], share: 0 };
    return { title: "Checking photos", counts: [...phone ? [] : [known], `${underLimit} likely`, checked < toCheck ? `${checked} checked, ${toCheck - checked} left` : `${checked} checked`], share: checked / toCheck };
}

/** A running search in one slim bar that stays in view. Stopped, it keeps its size, says what was kept and how to carry on. */
export function FlipBar({ bar, flips, quiet, onStop, onContinue }: { bar: BarState; flips: number; /** Something else on the page is the main thing to do. */ quiet: boolean; onStop: () => void; onContinue: () => void }) {
    const phone = usePhone(), running = bar.state === "running", progress = running ? bar.progress : null, busy = running && bar.stopping;
    const { title, counts, share } = running ? describe(progress, phone) : { title: bar.error ? "That didn't finish" : "Stopped", counts: [flips ? `${count(flips, "flip")} kept` : "No flips yet"], share: 0 };
    const at = progress ? FLIP_STAGES.indexOf(progress.stage) : 0;
    return <section className={styles.progress} data-state={bar.state} aria-label="Search progress">
        <span className={styles.thumb} aria-hidden="true">{progress?.now?.imageUrl && <img key={progress.now.imageUrl} src={progress.now.imageUrl} alt="" onError={event => { event.currentTarget.hidden = true; }} />}</span>
        <div className={styles.progressText}><b role="status">{busy ? "Stopping" : title}</b>
            <p>{counts.map((text, index) => <span key={index} data-live={index === counts.length - 1 || undefined}>{text}</span>)}</p></div>
        {running ? <button type="button" className={styles.secondary} aria-disabled={busy} onClick={() => { if (!busy) onStop(); }}>Stop</button>
            : <button type="button" className={quiet ? styles.secondary : styles.primary} onClick={onContinue}>{bar.error ? "Try again" : "Keep checking"}</button>}
        {running && <div className={styles.track} aria-hidden="true">{FLIP_STAGES.map((stage, index) => <i key={stage} data-state={index < at ? "done" : index === at ? "active" : undefined}><i style={{ scale: `${index < at ? 1 : index === at ? Math.max(.04, share) : 0} 1` }} /></i>)}</div>}
    </section>;
}
