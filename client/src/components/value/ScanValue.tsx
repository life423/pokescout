import { saveScanChoice } from "../../api";
import { useEffect, useMemo, useRef, useState } from "react";
import { fetchPrintingOptions, type PrintingOption, type PhotoGradeResult } from "../../api";
import { CardValuePanel, FINISH_NAMES, type ValueSuggestion } from "./CardValue";
import type { ValueTarget } from "../../../../shared/market-value.ts";
import { PHOTO_GRADES_SHOWN } from "../../../../shared/photo-grades.ts";
import { usePhone } from "../../phone.ts";
import styles from "./ScanValue.module.css";
import { EmptyPhoto } from "../common/EmptyPhoto.tsx";
import { StockPhoto } from "../common/StockPhoto.tsx";

// A card's value from what we know of it (name, number, set): find its exact printing in the
// price catalog, asking when that can't be settled, then show the value. Used after a photo
// grade and from the favorite cards.

const optionKey = (option: PrintingOption) => `${option.catalogId}:${option.finish}:${option.firstEdition ? "1st" : ""}`;

export function ScanValue({ result }: { result: PhotoGradeResult }) {
    if (!result.card?.name) return null;
    const suggestions: ValueSuggestion[] = [
        ...result.condition ? [{ label: `Raw · ${result.condition}`, target: { kind: "raw" as const, condition: result.condition } }] : [],
        ...PHOTO_GRADES_SHOWN && result.psa ? [{ label: `If PSA ${result.psa}`, target: { kind: "graded" as const, grader: "PSA" as const, grade: String(result.psa), qualifier: null } }] : [],
        ...PHOTO_GRADES_SHOWN && result.cgc ? [{ label: `If CGC ${result.cgc}`, target: { kind: "graded" as const, grader: "CGC" as const, grade: String(result.cgc), qualifier: null } }] : [],
    ];
    return <CardValueLookup card={{ ...result.card, name: result.card.name }} suggestions={suggestions} />;
}

type Edition = "unlimited" | "shadowless" | "first-edition";
const EDITIONS: readonly [Edition, string][] = [["unlimited", "Unlimited"], ["shadowless", "Shadowless"], ["first-edition", "1st Edition"]];
const editionOf = (option: PrintingOption): Edition =>
    option.firstEdition || option.edition === "first-edition" ? "first-edition" : option.edition === "shadowless" || /shadowless/i.test(option.set) ? "shadowless" : "unlimited";
const localNumber = (number: string) => number.split("/")[0]!.trim().toLowerCase().replace(/^0+(?=\w)/, "");
/** One card and finish: its editions (Base Set's Shadowless copies live on their own catalog record) are one choice with an edition menu. */
const cardKey = (option: PrintingOption) => JSON.stringify([option.name.toLowerCase(), localNumber(option.number), option.finish,
    option.set.replace(/\s*\((?:shadowless|1st edition|unlimited)\)\s*$/i, "").toLowerCase()]);
const setName = (option: PrintingOption) => option.set.replace(/\s*\((?:shadowless|1st edition|unlimited)\)\s*$/i, "");

/** `preset`: printings already found (a photo scan, a typed search), so no lookup is needed. `more`: the catalog had more matches than shown.
 * `target`: the condition or grade someone typed; it opens on that, and the condition buttons already show it.
 * `otherSet`: the set a photo showed has no match, so even a single card waits for a tap.
 * `editionFromPhoto`: the preset's order puts the edition a photo points to first. */
export function CardValueLookup({ scanPhoto, scanId, card, finish, suggestions = [], target, preset, more = false, editionFromPhoto = false, otherSet, remember, foldSales, salesLater }: {
    card: { name: string; number?: string | null; set?: string | null }; finish?: PrintingOption["finish"]; suggestions?: ValueSuggestion[]; target?: ValueTarget;
    scanPhoto?: string; scanId?: string; preset?: PrintingOption[]; more?: boolean; editionFromPhoto?: boolean; otherSet?: string | null; remember?: boolean; foldSales?: boolean; salesLater?: boolean;
}) {
    const [found, setFound] = useState<PrintingOption[] | null>(null);
    const options = preset ?? found;
    // The choice is kept by name, not as an object: its picture can arrive after it was picked.
    const [chosenKey, setChosenKey] = useState<string | null>(null);
    const only = !otherSet && options?.length && options.every(option => cardKey(option) === cardKey(options[0]!)) ? options[0]! : null;
    const chosen = options?.find(option => optionKey(option) === chosenKey) ?? only;
    function select(option: PrintingOption) {
        setChosenKey(optionKey(option));
        if (scanId && preset) void saveScanChoice(scanId, preset.indexOf(option)).catch(() => {});
    }
    const [compare, setCompare] = useState(false);
    const [picking, setPicking] = useState(false);
    // On a phone the edition is a word of the sentence over the graph. Another edition is another price panel, so it opens on the
    // condition being looked at, with the focus on that word.
    const phone = usePhone(), looking = useRef<ValueTarget | null>(null), named = target ?? suggestions[0]?.target;
    const root = useRef<HTMLDivElement>(null), worded = useRef(false);
    useEffect(() => { if (worded.current) root.current?.querySelector<HTMLElement>('[data-change-edition], [data-now] [data-kind="edition"]')?.focus({ preventScroll: true }); worded.current = false; }, [chosenKey]);
    const namedKey = JSON.stringify(named), namedBefore = useRef(namedKey);
    const opening = useMemo(() => {
        // Another condition was typed or scanned since, so that one leads.
        if (namedBefore.current !== namedKey) { namedBefore.current = namedKey; looking.current = null; }
        return looking.current ?? named;
    }, [chosenKey, namedKey]);
    const [error, setError] = useState<string | null>(null);
    const lookupKey = JSON.stringify([card.name, card.number, card.set, finish]);
    // Each card's printings in the order given (best guess first); the picker shows one entry per card.
    const cards = useMemo(() => {
        const groups = new Map<string, PrintingOption[]>();
        for (const option of options ?? []) groups.set(cardKey(option), [...groups.get(cardKey(option)) ?? [], option]);
        return [...groups.values()];
    }, [options]);
    useEffect(() => {
        setFound(null); setChosenKey(null); setPicking(false); setError(null); looking.current = null;
        if (preset) return;
        const controller = new AbortController();
        // A known finish narrows the choices, unless no printing has it.
        const show = (body: { options: PrintingOption[] }) => setFound(finish && body.options.some(option => option.finish === finish) ? body.options.filter(option => option.finish === finish) : body.options);
        fetchPrintingOptions(card, controller.signal, show).then(show, reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "The card's printing couldn't be found."); });
        return () => controller.abort();
    }, [lookupKey]);

    if (error) return <p className={styles.note} role="alert">{error}</p>;
    if (!options) return <p className={styles.note} aria-live="polite">Finding this card's value…</p>;
    if (!options.length) return <p className={styles.note}>No card in the price catalog matches that. Check the spelling, or add the card number from the bottom corner, like 4/102.</p>;
    // Once a card is chosen the choices fold away; "Change printing" brings them back.
    const choosing = !chosen || picking;
    const editions = chosen ? cards.find(group => group.some(option => optionKey(option) === optionKey(chosen))) ?? [chosen] : [];
    const editionChoices = EDITIONS.filter(([edition]) => editions.some(option => editionOf(option) === edition));
    const guessed = editionFromPhoto && editions[0] && chosen && optionKey(editions[0]) === optionKey(chosen);
    const several = editionChoices.length > 1;
    const scanEdition = scanId && chosen && several && <>
        <div className={styles.scanEdition}>
            <span>{EDITIONS.find(([key]) => key === editionOf(chosen))?.[1]}</span>
            <button type="button" data-change-edition aria-expanded={compare} onClick={() => setCompare(!compare)}>Change edition</button>
        </div>
        {compare && <div className={styles.compare} role="group" aria-label="Compare editions">
            {scanPhoto && <img src={scanPhoto} alt="Your scan" />}
            <div>{editionChoices.map(([key, label]) => {
                const option = editions.find(item => editionOf(item) === key)!;
                return <button type="button" key={key} aria-pressed={key === editionOf(chosen)} onClick={() => {
                    setCompare(false);
                    if (key !== editionOf(chosen)) { worded.current = true; select(option); }
                    else root.current?.querySelector<HTMLButtonElement>("[data-change-edition]")?.focus();
                }}>
                    {option.image && <span data-edition={key}><img alt="" src={option.image} onError={event => { event.currentTarget.hidden = true; }} /></span>}
                    {label}
                </button>;
            })}</div>
            <p className={styles.editionNote}>{editionChoices.some(([key]) => key === "first-edition") && "Look for the 1st Edition stamp. "}{editionChoices.some(([key]) => key === "shadowless") && "Shadowless has no shadow along the artwork’s right edge."}</p>
        </div>}
    </>;
    const editionPanel = !scanId && chosen && !picking && several && !phone && <div className={styles.editionPanel}>
        <p className={styles.editionTitle} id="value-edition">Edition</p>
        <div className={styles.editions} role="group" aria-labelledby="value-edition">{editionChoices.map(([edition, label]) => {
            const option = editions.find(item => editionOf(item) === edition)!;
            return <button key={edition} type="button" className={styles.edition} aria-pressed={editionOf(chosen) === edition} onClick={() => select(option)}>{label}</button>;
        })}</div>
        <p className={styles.editionNote}>{guessed ? "Picked from your photo. " : ""}{editionChoices.some(([edition]) => edition === "shadowless")
            ? "Shadowless cards have no drop shadow along the right side of the art box. 1st Edition has the round stamp below the art, on the left."
            : "1st Edition has the round stamp below the art, on the left."}</p>
    </div>;
    const editionWord = phone && several ? { value: editionOf(chosen!), choices: editionChoices.map(([edition]) => edition), guessed: !!guessed,
        onPick: (edition: Edition) => { worded.current = true; select(editions.find(item => editionOf(item) === edition)!); } } : undefined;
    return <div ref={root} className={styles.scanValue}>
        {choosing && <div className={styles.pick}>
            {scanPhoto && <img width="88" src={scanPhoto} alt="Your photo of the card" />}
            <div className={styles.pickHead}>
                <p className={styles.question}>{chosen ? "Change the printing" : otherSet ? `We couldn’t find it in ${otherSet}. Is it ${cards.length > 1 ? "one of these" : "this one"}?` : `Which one is yours? ${cards.length} ${cards.length === 1 ? "card matches" : "cards match"}.`}</p>
                {chosen && <button type="button" className={styles.cancel} onClick={() => setPicking(false)}>Keep {setName(chosen)}</button>}
            </div>
            <div className={styles.options} role="group" aria-label="Printings">{cards.map(group => {
                const first = group[0]!, editionsHere = EDITIONS.filter(([edition]) => group.some(option => editionOf(option) === edition)).map(([, label]) => label);
                return <button key={cardKey(first)} type="button" className={styles.option}
                    aria-pressed={chosen ? group.some(option => optionKey(option) === optionKey(chosen)) : false} onClick={() => { select(first); setPicking(false); }}>
                    {first.photo === "waiting" ? <EmptyPhoto className={styles.noArt} waiting /> : <StockPhoto where="check-value" printing={{ catalogId: first.catalogId, name: first.name, set: first.set,
                        number: first.number || null, edition: editionOf(first), finish: first.finish }} sources={[first.image]}
                        alt="" loading="lazy" fallback={<EmptyPhoto className={styles.noArt} />} />}
                    <span className={styles.optionText}><strong>{first.name}</strong><span>{setName(first)}</span>
                        <small>{first.number} · {FINISH_NAMES[first.finish]}{group.length > 1 ? ` · ${editionsHere.join(", ")}` : first.firstEdition ? " · 1st Edition" : ""}</small></span>
                </button>;
            })}</div>
            {more && <p className={styles.note}>More cards match. Add the set or the card number to narrow it down.</p>}
        </div>}
        {editionPanel}
        {chosen && !picking && <CardValuePanel key={optionKey(chosen)} catalogId={chosen.catalogId} finish={chosen.finish} firstEdition={chosen.firstEdition}
            card={chosen} scanned={!!scanId} scanEdition={scanEdition} editions={editionWord} onTarget={next => { looking.current = next; }} onChangePrinting={cards.length > 1 ? () => setPicking(true) : undefined}
            initialTarget={opening} suggestions={suggestions} remember={remember} foldSales={foldSales} salesLater={salesLater} />}
    </div>;
}
