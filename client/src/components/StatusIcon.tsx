import styles from "./StatusIcon.module.css";

export type StatusTone = "deal" | "warning" | "error";

// Color never carries a status alone: each tone has its own shape, so a verified deal (✓),
// a warning (▲) and an error (✕) stay distinct in grayscale and for color-blind viewers.
const PATHS: Record<StatusTone, string> = {
    deal: "M12 2.5a9.5 9.5 0 1 0 0 19 9.5 9.5 0 0 0 0-19Zm-4.2 9.8 2.9 2.9 5.6-6",
    warning: "M10.3 4a2 2 0 0 1 3.4 0l8 14a2 2 0 0 1-1.7 3H4a2 2 0 0 1-1.7-3ZM12 9v5m0 3h.01",
    error: "M12 2.5a9.5 9.5 0 1 0 0 19 9.5 9.5 0 0 0 0-19ZM8.8 8.8l6.4 6.4m0-6.4-6.4 6.4",
};

/** The shape that goes with a status color. Decorative: the words beside it carry the meaning. */
export function StatusIcon({ tone, size = 16 }: { tone: StatusTone; size?: number }) {
    return <svg className={styles.icon} data-tone={tone} aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={PATHS[tone]} /></svg>;
}
