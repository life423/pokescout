import { useId } from "react";

const CORNER = "M4 0H40Q44 0 44 4V44L31 60H4Q0 60 0 56V4Q0 0 4 0Z", WHOLE = "M4 0H40Q44 0 44 4V56Q44 60 40 60H4Q0 60 0 56V4Q0 0 4 0Z";
/** White wear by level, from none (mint) to damaged: x, y and size. */
const NICKS = [[], [[41, 3, 1.6]], [[2, 2, 2.6], [42, 58, 2.4], [22, 1, 1.2]], [[2, 2, 4], [42, 2, 3.4], [2, 58, 3.6], [1, 30, 1.8], [43, 22, 1.8]],
    [[2, 2, 4.6], [42, 2, 4], [2, 58, 4.4], [42, 58, 4.8], [1, 22, 2.6], [43, 38, 2.8], [20, 0, 2.6], [28, 60, 2.6]], [[2, 2, 6], [42, 2, 5], [2, 58, 6], [1, 24, 3], [43, 30, 3]]];

/** A drawn card with the wear its condition allows: whitened corners, then scratches, creases and a missing corner. */
export function WornCard({ wear }: { wear: number }) {
    const id = useId();
    const edge = "var(--text)", body = "color-mix(in oklab, var(--foil-lavender) 45%, var(--surface-image))";
    return <svg aria-hidden="true" width="44" height="60" viewBox="0 0 44 60">
        <defs><linearGradient id={`${id}f`} x1="0" y1="0" x2="1" y2="1">{["cyan", "gold", "pink", "lavender"].map((name, index) => <stop key={name} offset={[0, .35, .7, 1][index]} stopColor={`var(--foil-${name})`} />)}</linearGradient>
            <clipPath id={`${id}c`}><path d={wear === 5 ? CORNER : WHOLE} /></clipPath></defs>
        <g clipPath={`url(#${id}c)`} fill="none" stroke={edge}>
            <rect width="44" height="60" fill={body} stroke="none" /><rect x="4" y="9" width="36" height="23" rx="2" fill={`url(#${id}f)`} stroke="none" opacity={1 - wear * .13} />
            <path d="M5 5H24M5 38H38M5 43H32M5 48H36" strokeWidth="2" opacity=".85" />
            {NICKS[wear]!.map(([x, y, r]) => <circle key={`${x} ${y}`} cx={x} cy={y} r={r} fill={edge} stroke="none" />)}
            {wear > 2 && <path d="M9 13L25 29M15 11L36 27" opacity=".75" />}
            {wear > 3 && <path d="M0 41L17 37L44 43" strokeWidth="1.8" />}
            {wear > 4 && <path d="M28 0L22 20L29 38L24 60" strokeWidth="2.4" />}
        </g></svg>;
}
