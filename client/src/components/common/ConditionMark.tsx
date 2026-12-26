import styles from "./ConditionMark.module.css";

const FILLED: Record<string, number> = { mint: 5, "near-mint": 5, "lightly-played": 4, "moderately-played": 3, "heavily-played": 2, damaged: 1 };

/** Five steps beside a condition's name: the more that are lit, the better the card's condition. The name always stands next to it. */
export function ConditionMark({ condition }: { condition: string | null | undefined }) {
    const filled = FILLED[condition ?? ""];
    return filled ? <span className={styles.mark} data-tone={condition} aria-hidden="true">{[1, 2, 3, 4, 5].map(step => <i key={step} data-lit={step <= filled || undefined} />)}</span> : null;
}
