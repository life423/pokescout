import { CheckIcon } from "../../scanner/icons.tsx";
import styles from "./MintCheck.module.css";

/** A side of the card, cut out and straightened, and where it sat in its photo (from 0 to 1) so spots land in the right place. */
export interface CardSide { src: string; box: { x: number; y: number; width: number; height: number } }
export interface CardMark { id: string; at: { x: number; y: number }; state: "now" | "next" | "done" | "wear" | "also"; label?: string }

/** The whole card, with the spots the closer look is about marked on it. */
export function CardFace({ side, name, marks = [], quiet }: { side: CardSide; name: string; marks?: readonly CardMark[]; quiet?: boolean }) {
    const place = (value: number, start: number, size: number) => `${Math.min(97, Math.max(3, (value - start) / size * 100))}%`;
    return <figure className={styles.face} data-quiet={quiet || undefined}>
        <img src={side.src} alt={name} />
        {marks.map(mark => <span key={mark.id} className={styles.mark} data-state={mark.state} aria-hidden="true"
            style={{ left: place(mark.at.x, side.box.x, side.box.width), top: place(mark.at.y, side.box.y, side.box.height) }}>{mark.state === "done" ? <CheckIcon /> : mark.label}</span>)}
    </figure>;
}
