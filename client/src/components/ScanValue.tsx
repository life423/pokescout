import { useEffect, useState } from "react";
import { fetchPrintingOptions, type PrintingOption, type PhotoGradeResult } from "../api";
import { CardValuePanel, FINISH_NAMES, type FindCheaper, type ValueSuggestion } from "./CardValue";
import styles from "./ScanValue.module.css";

// A card's value from what we know of it (name, number, set): find its exact printing in the
// price catalog, asking when that can't be settled, then show the value. Used after a photo
// grade and from the favorite cards.

const optionKey = (option: PrintingOption) => `${option.catalogId}:${option.finish}:${option.firstEdition ? "1st" : ""}`;

export function ScanValue({ result, onFindCheaper }: { result: PhotoGradeResult; onFindCheaper?: FindCheaper }) {
    if (!result.card?.name) return null;
    const suggestions: ValueSuggestion[] = [
        ...result.condition ? [{ label: `Raw · ${result.condition}`, target: { kind: "raw" as const, condition: result.condition } }] : [],
        ...result.psa ? [{ label: `If PSA ${result.psa}`, target: { kind: "graded" as const, grader: "PSA" as const, grade: String(result.psa), qualifier: null } }] : [],
        ...result.cgc ? [{ label: `If CGC ${result.cgc}`, target: { kind: "graded" as const, grader: "CGC" as const, grade: String(result.cgc), qualifier: null } }] : [],
    ];
    return <CardValueLookup card={{ ...result.card, name: result.card.name }} suggestions={suggestions} onFindCheaper={onFindCheaper} />;
}

/** `preset`: printings already found (a photo scan, a typed search), so no lookup is needed. `more`: the catalog had more matches than shown. */
export function CardValueLookup({ card, finish, suggestions = [], preset, more = false, onFindCheaper }: {
    card: { name: string; number?: string | null; set?: string | null }; finish?: PrintingOption["finish"]; suggestions?: ValueSuggestion[];
    preset?: PrintingOption[]; more?: boolean; onFindCheaper?: FindCheaper;
}) {
    const [options, setOptions] = useState<PrintingOption[] | null>(null);
    const [chosen, setChosen] = useState<PrintingOption | null>(null);
    const [picking, setPicking] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const lookupKey = JSON.stringify([card.name, card.number, card.set, finish]);
    useEffect(() => {
        setOptions(null); setChosen(null); setPicking(false); setError(null);
        if (preset) { setOptions(preset); if (preset.length === 1) setChosen(preset[0]!); return; }
        const controller = new AbortController();
        fetchPrintingOptions(card, controller.signal).then(body => {
            // A known finish narrows the choices, unless no printing has it.
            const narrowed = finish && body.options.some(option => option.finish === finish) ? body.options.filter(option => option.finish === finish) : body.options;
            setOptions(narrowed);
            if (narrowed.length === 1) setChosen(narrowed[0]!);
        }, reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "The card's printing couldn't be found."); });
        return () => controller.abort();
    }, [lookupKey]);

    if (error) return <p className={styles.note} role="alert">{error}</p>;
    if (!options) return <p className={styles.note} aria-live="polite">Finding this card's value…</p>;
    if (!options.length) return <p className={styles.note}>No card in the price catalog matches that. Check the spelling, or add the card number from the bottom corner, like 4/102.</p>;
    // Once a printing is chosen the choices fold away; "Change printing" brings them back.
    const choosing = !chosen || picking;
    return <div className={styles.scanValue}>
        {choosing && <div className={styles.pick}>
            <div className={styles.pickHead}>
                <p className={styles.question}>{chosen ? "Change the printing" : `Which printing is it? ${options.length} match.`}</p>
                {chosen && <button type="button" className={styles.cancel} onClick={() => setPicking(false)}>Keep {chosen.set}</button>}
            </div>
            <div className={styles.options} role="group" aria-label="Printings">{options.map(option => <button key={optionKey(option)} type="button" className={styles.option}
                aria-pressed={chosen ? optionKey(chosen) === optionKey(option) : false} onClick={() => { setChosen(option); setPicking(false); }}>
                {option.image ? <img src={option.image} alt="" loading="lazy" /> : <span className={styles.noArt} aria-hidden="true" />}
                <span className={styles.optionText}><strong>{option.name}</strong><span>{option.set}</span>
                    <small>{option.number} · {FINISH_NAMES[option.finish]}{option.firstEdition ? " · 1st Edition" : ""}</small></span>
            </button>)}</div>
            {more && <p className={styles.note}>More cards match. Add the set or the card number to narrow it down.</p>}
        </div>}
        {chosen && !picking && <CardValuePanel key={optionKey(chosen)} catalogId={chosen.catalogId} finish={chosen.finish} firstEdition={chosen.firstEdition}
            card={chosen} onChangePrinting={options.length > 1 ? () => setPicking(true) : undefined}
            initialTarget={suggestions[0]?.target} suggestions={suggestions} onFindCheaper={onFindCheaper} />}
    </div>;
}
