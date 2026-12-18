import { useEffect, useState } from "react";
import { fetchPrintingOptions, type PrintingOption, type PhotoGradeResult } from "../api";
import { CardValuePanel, type FindCheaper, type ValueSuggestion } from "./CardValue";
import styles from "./ScanValue.module.css";

// After a photo grade: find the card's exact printing (asking when the photo can't settle it), then its value.

const FINISH = { holo: "Holo", "reverse-holo": "Reverse holo", "non-holo": "Non-holo" } as const;
const EDITION = { "first-edition": "1st Edition", shadowless: "Shadowless", unlimited: "Unlimited" } as const;
const optionKey = (option: PrintingOption) => `${option.catalogId}:${option.finish}`;

export function ScanValue({ result, onFindCheaper }: { result: PhotoGradeResult; onFindCheaper?: FindCheaper }) {
    const [options, setOptions] = useState<PrintingOption[] | null>(null);
    const [chosen, setChosen] = useState<PrintingOption | null>(null);
    const [error, setError] = useState<string | null>(null);
    useEffect(() => {
        if (!result.card?.name) return;
        const controller = new AbortController();
        setOptions(null); setChosen(null); setError(null);
        fetchPrintingOptions({ ...result.card, name: result.card.name }, result.id, controller.signal).then(body => {
            setOptions(body.options);
            if (body.options.length === 1) setChosen(body.options[0]!);
        }, reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "The card's printing couldn't be found."); });
        return () => controller.abort();
    }, [result.id]);

    const suggestions: ValueSuggestion[] = [
        ...result.condition ? [{ label: `Raw · ${result.condition}`, target: { kind: "raw" as const, condition: result.condition } }] : [],
        ...result.psa ? [{ label: `If PSA ${result.psa}`, target: { kind: "graded" as const, grader: "PSA" as const, grade: String(result.psa), qualifier: null } }] : [],
        ...result.cgc ? [{ label: `If CGC ${result.cgc}`, target: { kind: "graded" as const, grader: "CGC" as const, grade: String(result.cgc), qualifier: null } }] : [],
    ];
    if (error) return <p className={styles.note} role="alert">{error}</p>;
    if (!options) return <p className={styles.note} aria-live="polite">Finding this card's value…</p>;
    if (!options.length) return <p className={styles.note}>This card isn't in the price catalog yet, so it has no value here.</p>;
    return <div className={styles.scanValue}>
        {options.length > 1 && <div className={styles.pick}>
            <p className={styles.question}>{chosen ? "Printing" : "Which printing is it?"}</p>
            <div className={styles.options}>{options.map(option => <button key={optionKey(option)} type="button" className={styles.option}
                aria-pressed={chosen ? optionKey(chosen) === optionKey(option) : false} onClick={() => setChosen(option)}>
                {option.image && <img src={option.image} alt="" loading="lazy" />}
                <span><strong>{FINISH[option.finish]}</strong>{option.edition && option.edition !== "unlimited" ? ` · ${EDITION[option.edition]}` : ""}<small>{option.set} · {option.number}</small></span>
            </button>)}</div>
        </div>}
        {chosen && <CardValuePanel key={optionKey(chosen)} catalogId={chosen.catalogId} finish={chosen.finish} scanId={result.id}
            initialTarget={suggestions[0]?.target} suggestions={suggestions} onFindCheaper={onFindCheaper} />}
    </div>;
}
