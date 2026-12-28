import { useEffect, useState, type ReactNode, type Ref } from "react";
import { conditionName, limitingArea, type AreaSeverity, type PhotoGradeResult } from "../../../../shared/photo-grade.ts";
import type { MintSeen } from "../../../../shared/mint-check.ts";
import { conditionNote, mintWords, PHOTO_GRADES_SHOWN } from "../../../../shared/photo-grades.ts";
import { CardFace, type CardMark, type CardSide } from "./mint/CardFace.tsx";
import css from "./GradeDesk.module.css";

const AREA = { corners: "Corners", edges: "Edges", surface: "Surface", centering: "Centering" } as const;
const LEVEL: Record<AreaSeverity, [string, number]> = { "none-visible": ["Clean", 5], trace: ["Tiny flaw", 4], minor: ["Minor wear", 3], moderate: ["Moderate wear", 2], major: ["Heavy wear", 1], unassessable: ["Limited view", 0] };
export const WHY = PHOTO_GRADES_SHOWN ? "Why this grade" : "Why this condition";
export const formatCgc = (value: number) => Number.isInteger(value) ? String(value) : value.toFixed(1);
export const cardLine = ({ card }: Pick<PhotoGradeResult, "card">) => card && [card.name, card.number, card.set].filter(Boolean).join(" · ") || "Your card";

function useMedia(text: string) {
    const [on, setOn] = useState(() => matchMedia(text).matches);
    useEffect(() => { const query = matchMedia(text), change = () => setOn(query.matches); change(); query.addEventListener("change", change); return () => query.removeEventListener("change", change); }, [text]);
    return on;
}

/**
 * A new grade as one inspection desk: both sides of the card large, everything about its grade in the panel beside them.
 * On a phone the same parts stack. `more` is what follows from the grade, such as the card's value; it gets the full width below.
 */
export function GradeDesk({ result, cards, photos, offer, note, price, more, actions, heading }: {
    result: PhotoGradeResult; cards: Record<"front" | "back", CardSide>;
    /** The closer look's photos, by look. */
    photos: Record<string, string>;
    offer?: ReactNode; note?: ReactNode; price?: ReactNode; more: ReactNode; actions: ReactNode; heading: Ref<HTMLHeadingElement>;
}) {
    // Where the screen is wide but not tall, the four areas go under the card, so the whole result shows without scrolling.
    const under = useMedia("(min-width: 1100px) and (max-width: 2199px) and (min-aspect-ratio: 1 / 1)");
    const { areas } = result, mint = result.mint && mintWords(result.mint), findings = mint?.findings ?? [], worst = limitingArea(areas);
    const told = (text: string) => conditionNote(text, conditionName(result));
    // One amber place at most: the wear that matters most comes first.
    const main = findings.find(item => item.wear);
    const marks = (side: "front" | "back") => findings.flatMap((item): CardMark[] => item.side !== side ? [] : [...item.at ? [item.at] : [], ...item.more ?? []]
        .map((at, spot) => ({ id: `${item.look}-${spot}`, at, state: item === main ? "wear" : item.wear ? "also" : "done", label: item.wear ? "!" : undefined })));
    const card = (item: MintSeen) => <li key={item.look} data-wear={item === main ? "main" : item.wear ? "also" : undefined}>
        {photos[item.look] && <div className={css.close} data-in={item.close || undefined}><img src={photos[item.look]} alt="" style={{ objectPosition: item.focus, transformOrigin: item.focus }} /></div>}<p><strong>{item.place}</strong><span>{item.found}</span></p></li>;
    const why = <section className={css.why} aria-labelledby="why-this-grade"><h3 id="why-this-grade">{WHY}</h3><ul>{areas.map(area => {
        const [label, level] = area.severity ? LEVEL[area.severity] : ["No notes", 0];
        return <li key={area.area} data-worst={area.area === worst && !main || undefined}>
            <h4>{AREA[area.area]}</h4><span className={css.level}>{label}</span>
            <span className={css.meter} aria-hidden="true">{[1, 2, 3, 4, 5].map(step => <i key={step} data-on={step <= level || undefined} />)}</span>
            {area.notes.map(text => <p key={text}>{told(text)}</p>)}</li>;
    })}</ul></section>;
    return <div className={css.page} data-grade-desk>
        <div className={css.glow} aria-hidden="true"><img src={cards.front.src} alt="" /></div>
        <div className={css.room}><div className={css.desk} data-mint={(result.psa ?? 0) >= (PHOTO_GRADES_SHOWN ? 10 : 9) && mint ? true : undefined} data-first={findings.length ? undefined : true}>
            <div className={css.left}><div className={css.cards}>{(["front", "back"] as const).map(side => <div key={side}><CardFace side={cards[side]} name={side === "front" ? "Front of your card" : "Back of your card"} marks={marks(side)} /></div>)}</div>{under && why}</div>
            <div className={css.panel}>
                <section className={css.grade}>
                    <h2 tabIndex={-1} ref={heading}>{cardLine(result)}</h2>
                    {!PHOTO_GRADES_SHOWN ? <p className={css.verdict}><span>Condition</span><strong>{conditionName(result)}</strong></p> : <div className={css.numbers}>
                        <p className={css.psa}><span>PSA</span><strong>{result.psa ?? "–"}</strong></p>
                        <div><p className={css.cgc}><span>CGC</span><strong>{result.cgc === null ? "–" : formatCgc(result.cgc)}</strong></p>
                            {result.condition && <p className={css.condition}>{conditionName(result)}</p>}</div>
                    </div>}
                    {mint && <h3>{mint.title}</h3>}
                    <p className={css.summary}>{mint ? mint.summary : told(result.summary)}</p>
                    {note}
                    {price}
                </section>
                {offer}
                {findings.length > 0 && <section className={css.found} aria-labelledby="closer-look"><h3 id="closer-look">What the close‑ups show</h3><ul>{findings.map(card)}</ul></section>}
                {!under && why}
                <div className={css.actions}>{actions}</div>
                {PHOTO_GRADES_SHOWN && <p className={css.fine}>Not an official PSA or CGC grade.</p>}
            </div>
            <div className={css.more}>{more}</div>
        </div></div>
    </div>;
}
