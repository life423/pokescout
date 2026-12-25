import styles from "./MintCheck.module.css";

/** Under the grade, only on a card that could be mint. */
export function MintOffer({ started, onStart }: { started: boolean; onStart: () => void }) {
    return <section className={styles.offer} aria-labelledby="could-be-mint">
        <div>
            <h3 id="could-be-mint">This card could be mint</h3>
            <p>{started ? "Pick up where you left off." : "Answer a few questions about this copy. Your grade stays if you stop."}</p>
        </div>
        <button type="button" className={styles.primary} onClick={onStart}>{started ? "Keep checking" : "Check if it's mint"}</button>
    </section>;
}
