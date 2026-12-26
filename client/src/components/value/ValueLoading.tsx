import { EmptyPhoto } from "../common/EmptyPhoto.tsx";
import styles from "./ValueLoading.module.css";

/** Check value's wait while the card is found: the three steps, then an outline of the result in the
 * same layout as CardValue's first column, so the card and its prices drop into place without a jump. */
export function ValueLoading({ query }: { query: string }) {
    return <div className={styles.loading} role="status" aria-live="polite">
        <ol className={styles.steps} aria-label="Progress">
            <li data-state="on" aria-current="step">Finding your card</li>
            <li>Recent sales</li>
            <li>TCGplayer price</li>
        </ol>
        <div className={styles.hero} aria-hidden="true">
            <div className={styles.identity}><EmptyPhoto className={styles.art} waiting /><span className={styles.name}><i /><i /></span></div>
            <span className={styles.choices} />
            <div className={styles.block}>
                <span className={styles.ours}><b>Pokescout price</b><i /><i /></span>
                <div className={styles.estimates}>
                    <span className={styles.estimate} data-source="ebay"><b>Recent sales</b><i /></span>
                    <span className={styles.estimate} data-source="tcgplayer"><b>TCGplayer</b><i /></span>
                </div>
            </div>
        </div>
        <p className={styles.note}>Looking through every printing of “{query}”…</p>
    </div>;
}
