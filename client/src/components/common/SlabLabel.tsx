import styles from "./SlabLabel.module.css";

/** A grade from a grading company's slab: just the facts, no logos or trade dress. */
export function SlabLabel({ grader, grade, size = "md" }: { grader: string; grade: string | number; size?: "sm" | "md" }) {
    return <span className={styles.label} data-size={size}>
        <span className={styles.grader}>{grader}</span>
        <span className={styles.grade}>{grade}</span>
    </span>;
}
