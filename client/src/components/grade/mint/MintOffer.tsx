import { PHOTO_GRADES_SHOWN } from "../../../../../shared/photo-grades.ts";
import styles from "./MintCheck.module.css";

/** What the offer is for: a first check, one stopped partway, or what was skipped once it ended. */
export type OfferFor = "start" | "resume" | "skipped" | "lamp";
const WORDS: Record<OfferFor, [title: string, text: string, button: string]> = {
    start: ["This card could be mint", (PHOTO_GRADES_SHOWN ? "Earn a 9 or 10. " : "") + "It starts with four photos of the back corners.", "Check if it's mint"],
    resume: ["This card could be mint", "Pick up where you left off.", "Keep checking"],
    skipped: ["This card could be mint", PHOTO_GRADES_SHOWN ? "Add what you skipped to go for a 9 or 10." : "Add what you skipped to find out.", "Keep checking"],
    lamp: ["This card could be a 10", "Two photos under a lamp are the last step.", "Add the lamp photos"],
};

/** Under the grade, only on a card that could be mint. */
export function MintOffer({ now, onStart }: { now: OfferFor; onStart: () => void }) {
    const [title, text, button] = WORDS[now];
    return <section className={styles.offer} aria-labelledby="could-be-mint">
        <div>
            <h3 id="could-be-mint">{title}</h3>
            <p>{text}</p>
        </div>
        <button type="button" className={styles.primary} onClick={onStart}>{button}</button>
    </section>;
}
