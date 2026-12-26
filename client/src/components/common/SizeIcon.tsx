/** Two arrows on a diagonal: pointing in to shrink, out to grow. */
export const SizeIcon = ({ to }: { to: "small" | "big" }) => <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d={to === "small" ? "M20 4l-6 6M14 5v5h5M4 20l6-6M10 19v-5H5" : "M14 10l6-6M15 4h5v5M10 14l-6 6M9 20H4v-5"} /></svg>;
