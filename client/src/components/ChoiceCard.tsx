import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { largeBackupScan } from "../../../shared/backup-scan.ts";
import styles from "./ChoiceCard.module.css";

/** A spot on the card, as fractions of its width and height, and how far to zoom in. */
export interface Spot { x: number; y: number; zoom: number }
const RATIO = 88 / 63;
/** Place a picture so that `spot` sits in the middle of a frame `shape` times as tall as it is wide, never past the picture's edge. */
function zoomed({ x, y, zoom }: Spot, shape: number): CSSProperties {
    const tall = zoom * RATIO / shape;
    const offset = (at: number, size: number) => -Math.max(0, Math.min(size - 1, at * size - .5)) * 100;
    return { width: `${zoom * 100}%`, height: `${tall * 100}%`, left: `${offset(x, zoom)}%`, top: `${offset(y, tall)}%` };
}
/** The large scan first; the small one if that fails. */
export const scanSources = (url: string) => /^https:\/\/assets\.tcgdex\.net\/.*\/low\.webp$/.test(url) ? [url.replace("/low.webp", "/high.webp"), url] : [...new Set([largeBackupScan(url), url])];

/** One card in a choice: the outline is there from the start and the picture fades in over it, so nothing moves.
 * `crop` shows only the part every edition shares, `lens` magnifies the mark that tells an edition, `shine` draws a finish. */
export function ChoiceCard({ sources, crop, lens, shine, mark, onMissing }: {
    sources: readonly string[]; crop?: Spot; lens?: Spot & { side: "left" | "right" }; shine?: "holo" | "reverse-holo"; mark?: "stamp" | "shadow"; onMissing?: () => void;
}) {
    const list = sources.flatMap(scanSources), key = list.join(" ");
    const [state, setState] = useState({ key, index: 0, loaded: false });
    const { index, loaded } = state.key === key ? state : { index: 0, loaded: false };
    const src = list[index], failed = list.length > 0 && !src;
    useEffect(() => { if (failed) onMissing?.(); }, [failed]);
    const picture = (style?: CSSProperties): ReactNode => src && <img key={src} src={src} alt="" decoding="async" referrerPolicy="no-referrer" style={style}
        onLoad={() => setState({ key, index, loaded: true })} onError={() => setState(last => last.key === key && last.index !== index ? last : { key, index: index + 1, loaded: false })} />;
    return <span className={styles.card} data-loaded={loaded || undefined} data-mark={mark} aria-hidden="true">
        <span className={styles.outline}>{mark === "stamp" && <i>1</i>}</span>
        <span className={styles.picture}>{picture(crop && zoomed(crop, RATIO))}</span>
        {shine && <span className={styles.shine} data-finish={shine} />}
        {lens && src && <span className={styles.lens} data-side={lens.side} style={{ top: `${Math.min(62, lens.y * 100 - 5)}%` }}>{picture(zoomed(lens, 1))}</span>}
    </span>;
}
