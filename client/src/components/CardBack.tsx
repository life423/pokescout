import type { CSSProperties } from "react";
import styles from "./CardBack.module.css";

/** Pokescout's own card back, for a card nobody has looked at yet: a scout's compass star on a foil-edged field. */
export function CardBack({ className = "", style }: { className?: string; style?: CSSProperties }) {
    return <span className={`${styles.back} ${className}`} style={style} aria-hidden="true">
        <svg viewBox="0 0 100 140" focusable="false">
            <g className={styles.rings}><circle cx="50" cy="70" r="37" /><circle cx="50" cy="70" r="28" /><path d="M50 14v18M50 108v18M8 70h7M85 70h7" /></g>
            <g className={styles.corners}><path d="M12 26V12h14M74 12h14v14M88 114v14H74M26 128H12v-14" /></g>
            <path className={styles.minor} d="M50 70 32 52l14 9zM50 70l18-18-9 14zM50 70l18 18-14-9zM50 70 32 88l9-14z" />
            <path className={styles.star} d="M50 38l7 25 25 7-25 7-7 25-7-25-25-7 25-7z" />
            <path className={styles.shade} d="M50 38v32l7-7zM82 70H50l7 7zM50 102V70l-7 7zM18 70h32l-7-7z" />
            <circle className={styles.hub} cx="50" cy="70" r="3.5" />
        </svg>
    </span>;
}
