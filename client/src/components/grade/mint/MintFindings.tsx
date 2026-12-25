import styles from "./MintCheck.module.css";

export interface MintFinding { photo: string; place: string; found: string; wear: boolean; /** Where the flaw is in the photo, so a crop keeps it in view. */ focus?: string;
    /** Where it is on the card, to mark it there. */ side?: "front" | "back"; at?: { x: number; y: number };
    /** Other spots that look the same. */ more?: { x: number; y: number }[] }

/** After the final look: what each new photo showed, next to the grade it led to. */
export function MintFindings({ title, summary, findings }: { title: string; summary: string; findings: readonly MintFinding[] }) {
    return <section className={styles.findings} aria-labelledby="closer-look">
        <h3 id="closer-look">{title}</h3>
        <p>{summary}</p>
        {findings.length > 0 && <ul>{findings.map(item => <li key={item.place} data-wear={item.wear || undefined}>
            <img src={item.photo} alt="" style={{ objectPosition: item.focus }} />
            <div><strong>{item.place}</strong><span>{item.found}</span></div>
        </li>)}</ul>}
    </section>;
}
