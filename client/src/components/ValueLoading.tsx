import styles from "./ValueLoading.module.css";

/** Check value's wait while the card is found: the three steps, then an outline of the result in the
 * same layout as CardValue's header, so the card and both prices drop into place without a jump. */
export function ValueLoading({ query }: { query: string }) {
    return <div className={styles.loading} role="status" aria-live="polite">
        <ol className={styles.steps} aria-label="Progress">
            <li data-state="on" aria-current="step">Finding your card</li>
            <li>Recent sales</li>
            <li>TCGplayer price</li>
        </ol>
        <div className={styles.hero} aria-hidden="true">
            <div className={styles.identity}><span className={styles.art} /><span className={styles.name}><i /><i /></span></div>
            <div className={styles.estimates}>
                <span className={styles.estimate} data-source="ebay"><b>Recent sales</b><i /><i /></span>
                <span className={styles.estimate} data-source="tcgplayer"><b>TCGplayer</b><i /><i /></span>
            </div>
        </div>
        <p className={styles.note}>Looking through every printing of “{query}”…</p>
    </div>;
}
