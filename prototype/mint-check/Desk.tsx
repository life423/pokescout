// The result as one inspection desk: both sides of the card large, everything about its grade in the panel beside them.
// On a phone the same parts stack. For the app once the look is agreed.
import { useEffect, useState, type ReactNode, type Ref } from "react";
import { CardFace, type CardMark, type CardSide } from "../../client/src/components/grade/mint/CardFace.tsx";
import type { MintFinding } from "../../client/src/components/grade/mint/MintFindings.tsx";
import type { Grade } from "./samples.ts";
import css from "./Desk.module.css";

const AREA = { corners: "Corners", edges: "Edges", surface: "Surface", centering: "Centering", front: "Front", back: "Back" } as Record<string, string>;
const WEAR = { "none-visible": ["Clean", 5], trace: ["Tiny flaw", 4], minor: ["Minor wear", 3], moderate: ["Worn", 2], major: ["Heavy wear", 1] } as Record<string, [string, number]>;

// Where the screen is wide but not tall, the four areas go under the card, so the whole result shows without scrolling.
const UNDER = "(min-width: 1100px) and (max-width: 2199px) and (min-aspect-ratio: 1 / 1)";

export function Desk({ name, cards, grade, art, mint, findings, title, summary, offer, actions, heading }: {
    name: string; cards: Record<"front" | "back", CardSide>; grade: Grade; art: string; mint: boolean;
    findings: readonly MintFinding[]; title?: string; summary?: string; offer?: ReactNode; actions: ReactNode; heading: Ref<HTMLHeadingElement>;
}) {
    const level = (area: Grade["areas"][number]) => WEAR[area.severity ?? "none-visible"]!, lowest = Math.min(...grade.areas.map(area => level(area)[1]));
    const worst = lowest < 4 ? grade.areas.find(area => level(area)[1] === lowest) : undefined;
    // One amber place at most: the wear that matters most comes first.
    const main = findings.find(item => item.wear), stays = findings.length === 0;
    const marks = (side: "front" | "back"): CardMark[] => findings.flatMap((item, index) => item.side === side ? [...item.at ? [item.at] : [], ...item.more ?? []].map((at, spot) => ({ id: `${item.place}${index}-${spot}`, at, state: item === main ? "wear" as const : item.wear ? "also" as const : "done" as const, label: item.wear ? "!" : undefined })) : []);
    const [under, setUnder] = useState(() => matchMedia(UNDER).matches);
    useEffect(() => { const query = matchMedia(UNDER), change = () => setUnder(query.matches); query.addEventListener("change", change); return () => query.removeEventListener("change", change); }, []);
    const why = <section className={css.why}><h3>Why this grade</h3><ul>{grade.areas.map(area => <li key={area.area} data-worst={area === worst || undefined}>
        <h4>{AREA[area.area]}</h4><span className={css.level}>{level(area)[0]}</span>
        <span className={css.meter} aria-hidden="true">{[1, 2, 3, 4, 5].map(step => <i key={step} data-on={step <= level(area)[1] || undefined} />)}</span>
        <p>{area.notes[0]}</p></li>)}</ul></section>;
    return <div className={css.desk} data-mint={mint || undefined} data-first={stays || undefined}>
        <div className={css.glow} aria-hidden="true"><img src={art} alt="" /></div>
        <div className={css.left}><div className={css.cards}>{(["front", "back"] as const).map(side => <div key={side} data-side={side}><CardFace side={cards[side]} name={side === "front" ? "Front of your card" : "Back of your card"} marks={marks(side)} /></div>)}</div>{under && why}</div>
        <div className={css.panel}>
            <section className={css.grade}>
                <h2 tabIndex={-1} ref={heading}>{name}</h2>
                <div className={css.numbers}>
                    <p className={css.psa}><span>PSA</span><strong>{grade.psa}</strong></p>
                    <div><p className={css.cgc}><span>CGC</span><strong>{grade.cgc}</strong></p><p className={css.condition}>{grade.conditionName}</p></div>
                </div>
                {title && stays && <h3>{title}</h3>}
                <p className={css.summary}>{title ? summary : grade.summary}</p>
            </section>
            {offer}
            {title && !stays && <section className={css.found}><h3>{title}</h3>
                <ul>{findings.map((item, index) => <li key={item.place + index} data-wear={item === main ? "main" : item.wear ? "also" : undefined}>
                    <img src={item.photo} alt="" style={{ objectPosition: item.focus }} /><p><strong>{item.place}</strong><span>{item.found}</span></p></li>)}</ul>
            </section>}
            {!under && why}
            <div className={css.actions}>{actions}</div>
            <p className={css.fine}>Not an official PSA or CGC grade.</p>
        </div>
    </div>;
}
