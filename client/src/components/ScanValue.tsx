import { useEffect, useState } from "react";
import { fetchPrintingOptions, type PrintingOption, type PhotoGradeResult } from "../api";
import { CardValuePanel, type FindCheaper, type ValueSuggestion } from "./CardValue";
import styles from "./ScanValue.module.css";

// A card's value from what we know of it (name, number, set): find its exact printing in the
// price catalog, asking when that can't be settled, then show the value. Used after a photo
// grade and from the favorite cards.

const FINISH = { holo: "Holo", "reverse-holo": "Reverse holo", "non-holo": "Non-holo" } as const;
const EDITION = { "first-edition": "1st Edition", shadowless: "Shadowless", unlimited: "Unlimited" } as const;
const optionKey = (option: PrintingOption) => `${option.catalogId}:${option.finish}`;

export function ScanValue({ result, onFindCheaper }: { result: PhotoGradeResult; onFindCheaper?: FindCheaper }) {
    if (!result.card?.name) return null;
    const suggestions: ValueSuggestion[] = [
        ...result.condition ? [{ label: `Raw · ${result.condition}`, target: { kind: "raw" as const, condition: result.condition } }] : [],
        ...result.psa ? [{ label: `If PSA ${result.psa}`, target: { kind: "graded" as const, grader: "PSA" as const, grade: String(result.psa), qualifier: null } }] : [],
        ...result.cgc ? [{ label: `If CGC ${result.cgc}`, target: { kind: "graded" as const, grader: "CGC" as const, grade: String(result.cgc), qualifier: null } }] : [],
    ];
    return <CardValueLookup card={{ ...result.card, name: result.card.name }} scanId={result.id} suggestions={suggestions} onFindCheaper={onFindCheaper} />;
}

export function CardValueLookup({ card, finish, scanId, suggestions = [], onFindCheaper }: {
    card: { name: string; number?: string | null; set?: string | null }; finish?: PrintingOption["finish"]; scanId?: string; suggestions?: ValueSuggestion[]; onFindCheaper?: FindCheaper;
}) {
    const [options, setOptions] = useState<PrintingOption[] | null>(null);
    const [chosen, setChosen] = useState<PrintingOption | null>(null);
    const [error, setError] = useState<string | null>(null);
    const lookupKey = JSON.stringify([card.name, card.number, card.set, finish, scanId]);
    useEffect(() => {
        const controller = new AbortController();
        setOptions(null); setChosen(null); setError(null);
        fetchPrintingOptions(card, scanId, controller.signal).then(body => {
            // A known finish narrows the choices, unless no printing has it.
            const narrowed = finish && body.options.some(option => option.finish === finish) ? body.options.filter(option => option.finish === finish) : body.options;
            setOptions(narrowed);
            if (narrowed.length === 1) setChosen(narrowed[0]!);
        }, reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "The card's printing couldn't be found."); });
        return () => controller.abort();
    }, [lookupKey]);

    if (error) return <p className={styles.note} role="alert">{error}</p>;
    if (!options) return <p className={styles.note} aria-live="polite">Finding this card's value…</p>;
    if (!options.length) return <p className={styles.note}>This card isn't in the price catalog yet, so it has no value here.</p>;
    return <div className={styles.scanValue}>
        {options.length > 1 && <div className={styles.pick}>
            <p className={styles.question}>{chosen ? "Printing" : "Which printing is it? Pick one to see its value."}</p>
            <div className={styles.options}>{options.map(option => <button key={optionKey(option)} type="button" className={styles.option}
                aria-pressed={chosen ? optionKey(chosen) === optionKey(option) : false} onClick={() => setChosen(option)}>
                {option.image && <img src={option.image} alt="" loading="lazy" />}
                <span><strong>{FINISH[option.finish]}</strong>{option.edition && option.edition !== "unlimited" ? ` · ${EDITION[option.edition]}` : ""}<small>{option.set} · {option.number}</small></span>
            </button>)}</div>
        </div>}
        {chosen && <CardValuePanel key={optionKey(chosen)} catalogId={chosen.catalogId} finish={chosen.finish} scanId={scanId}
            initialTarget={suggestions[0]?.target} suggestions={suggestions} onFindCheaper={onFindCheaper} />}
    </div>;
}
