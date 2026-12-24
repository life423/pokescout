import styles from "./EmptyPhoto.module.css";

/** A card picture's space, held while the picture is on its way and kept when there turns out to be none, so nothing around it moves. */
export function EmptyPhoto({ className, waiting = false, children }: { className?: string; waiting?: boolean; children?: string }) {
    return <span className={`${styles.slot} ${className ?? ""}`} data-waiting={waiting || undefined} aria-hidden="true">{children && <span className={styles.note}>{children}</span>}</span>;
}
