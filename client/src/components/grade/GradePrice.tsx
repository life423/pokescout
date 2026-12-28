import { useEffect, useRef, useState } from "react";
import { conditionName, type ConditionCode, type PhotoGradeResult } from "../../../../shared/photo-grade.ts";
import { fetchPrintingOptions, type PrintingOption } from "../../api";
import styles from "./PhotoGrader.module.css";

export type OpenGradePrice = (printing: PrintingOption, condition: ConditionCode) => void;

const normalize = (text: string) => text.trim().toLowerCase();
const numberKey = (text: string) => normalize(text).replace(/^#?0*(?=\d)/, "").replace(/\s*\/\s*/g, "/");

export function GradePrice({ result, active, onValue }: {
    result: PhotoGradeResult; active: boolean; onValue: OpenGradePrice;
}) {
    const [options, setOptions] = useState<PrintingOption[]>();
    const [waiting, setWaiting] = useState(false);
    const [error, setError] = useState(false);
    const pending = useRef<AbortController | null>(null);
    useEffect(() => {
        if (!active) setWaiting(false);
        return () => { pending.current?.abort(); pending.current = null; };
    }, [active]);
    const mint = conditionName(result) === "Mint";
    const condition = mint ? "NM" : result.condition;
    const card = result.card as (NonNullable<PhotoGradeResult["card"]> & {
        language?: string; finish?: string; edition?: string; catalogId?: string;
    }) | null;
    if (result.status !== "graded" || !card?.name?.trim() || !condition) return null;
    // The grade identifies the card, but does not certify its finish, language or edition.
    // Keep the choices on Grade so returning from Prices never repeats a lookup.
    async function check() {
        if (!active || pending.current || !card?.name) return;
        if (options?.length) { setOptions(undefined); return; }
        const controller = new AbortController();
        pending.current = controller;
        setWaiting(true);
        setError(false);
        try {
            const found = await fetchPrintingOptions({ ...card, name: card.name }, controller.signal);
            if (controller.signal.aborted) return;
            // Catalog suggestions can include a different set or number. Never silently
            // substitute it, even when there is only one suggestion.
            setOptions(found.options.filter((option: PrintingOption & { language?: string }) =>
                (!card.catalogId || card.catalogId === option.catalogId) &&
                (!card.finish || card.finish === option.finish) && (!card.edition || card.edition === option.edition) &&
                (!card.language || card.language === option.language) &&
                (!card.set || normalize(option.set) === normalize(card.set)) &&
                (!card.number || numberKey(option.number) === numberKey(card.number))));
        } catch {
            if (!controller.signal.aborted) setError(true);
        } finally {
            if (!controller.signal.aborted) { pending.current = null; setWaiting(false); }
        }
    }
    return <>
        <button className={styles.secondary} type="button" disabled={waiting} aria-expanded={!!options?.length} onClick={check}>
            {waiting ? "Finding printings…" : options?.length ? "Close printings" : mint ? "Check value on Near Mint+" : "Check value"}
        </button>
        {mint && <p className={styles.fine}>Until there are enough verified Mint sales, this comparison uses Near Mint sales.</p>}
        {error && <p role="alert">Couldn’t load printings. Try again.</p>}
        {options && (options.length ? <>
            <p role="status">Choose the printing that matches your card.</p>
            {options.map((option: PrintingOption & { language?: string }) => <button type="button" className={styles.secondary}
                key={[option.catalogId, option.edition, option.finish].join(":")} onClick={() => onValue(option, condition)}>
                {option.language && option.language.toUpperCase() + " · "}{option.name} · {option.set} · {option.number} · {option.finish}
                {option.firstEdition ? " · 1st Edition" : option.edition ? " · " + option.edition : ""}
            </button>)}
        </> : <p role="status">No printing found. Check the set and number in Prices.</p>)}
    </>;
}
