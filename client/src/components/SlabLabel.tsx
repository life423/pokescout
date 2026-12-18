import styles from "./SlabLabel.module.css";

/** A grade shown the way it appears on the slab: printed black on a white label with a thin
 * colored top edge. Generic on purpose: no grader logos or trade dress, just the facts. */
export function SlabLabel({ grader, grade, detail, size = "md" }: { grader: string; grade: string | number; detail?: string; size?: "sm" | "md" }) {
    return <span className={styles.label} data-size={size}>
        <span className={styles.grader}>{grader}</span>
        <span className={styles.grade}>{grade}</span>
        {detail && <span className={styles.detail}>{detail}</span>}
    </span>;
}
