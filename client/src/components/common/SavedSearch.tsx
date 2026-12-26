import { useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { readSaved, savedChoices, suggestSaved, writeSaved, type SavedCard, type SavedChoice } from "../../../../shared/saved-words.ts";
import { useBack } from "../../back.ts";
import { closeKeyboard } from "../../keyboard.ts";
import { SearchBox, type SearchPrompt } from "../find/SearchBox.tsx";
import choiceStyles from "../find/SearchChoices.module.css";
import pickStyles from "../find/SetPicks.module.css";
import { CardBack } from "./CardBack.tsx";
import { SuggestionPanel } from "./CardPicks.tsx";
import { SavedPhoto } from "./SavedPhoto.tsx";
import { useSuggesting } from "./smart-suggest.ts";
import styles from "./SavedSearch.module.css";

type Kind = "printing" | "condition";
const GROUPS = ["Condition", "PSA", "CGC", "BGS"] as const;
const groupOf = (state: string) => GROUPS.find(group => state.startsWith(group + " ")) ?? "Condition";
const WEAR = ["Mint", "Mint or near mint", "Near mint", "Lightly played or better", "Lightly played", "Moderately played or better", "Moderately played", "Heavily played", "Any but damaged", "Damaged"];

/** The living words over a list of the person's own cards. The list below narrows with every letter, so there is no button, and only
 * sets, conditions and grades found among `cards` light up or are offered. */
export function SavedSearch({ text, onText, cards, label, placeholder, state, noun, onEngage = () => {} }: {
    text: string; onText: (text: string) => void; cards: readonly SavedCard[]; label: string; placeholder: string; /** What a card's condition is called here. */ state: "Condition" | "Grade"; noun: (count: number) => string; /** The box is in use, so `cards` is wanted. */ onEngage?: () => void;
}) {
    const id = useId(), finish = useSuggesting(), field = useRef<HTMLTextAreaElement>(null), form = useRef<HTMLFormElement>(null), panel = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState<Kind | null>(null), [engaged, setEngaged] = useState(false);
    const reading = useMemo(() => readSaved(text, cards), [text, cards]), choices = useMemo(() => savedChoices(cards, reading), [cards, reading]);
    const suggestions = useMemo(() => finish.typing ? suggestSaved(cards, text, noun) : { typed: "", items: [] }, [finish.typing, cards, text]);
    const suggesting = !open && suggestions.items.length > 0;
    const close = () => { form.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus(); setOpen(null); };
    useBack(open !== null, close, panel);
    const said = (kind: Kind) => reading.words.filter(word => word.kind === kind).map(word => text.slice(word.start, word.end)).join(" ");
    const prompts: SearchPrompt[] = !engaged && !text ? [] : ([["printing", "Set", choices.sets], ["condition", state, choices.states]] as const)
        // With one answer left there is nothing to choose.
        .flatMap(([kind, promptLabel, left]) => said(kind) || left.length > 1 ? [{ kind, label: promptLabel, value: said(kind), written: Boolean(said(kind)) }] : []);
    function write(next: string) { onText(next); finish.stop(); }
    function choose(kind: Kind, value: string) { write(writeSaved(text, reading.words, kind, value)); close(); }
    function pick(value: string) { write(value); closeKeyboard(); }
    function keys(event: KeyboardEvent) {
        if (event.nativeEvent.isComposing) return;
        const typing = event.target === field.current;
        if (typing && event.key === "Enter") { event.preventDefault(); const chosen = suggesting && suggestions.items[finish.active]; if (chosen) pick(chosen.value); else { finish.stop(); closeKeyboard(); } }
        else if (typing && finish.onKey(event, suggesting ? suggestions.items.length : 0)) return;
        else if (event.key === "Escape" && open) { event.preventDefault(); close(); }
    }
    return <form ref={form} className={styles.form} role="search" noValidate onSubmit={event => event.preventDefault()} onKeyDown={keys} onBlur={event => { if ((event.target as Element) === field.current) finish.stop(); }}>
        <SearchBox compact boxRef={null} fieldRef={field} id={`${id}-text`} label={label} placeholder={placeholder} text={text} words={reading.words} prompts={suggesting ? [] : prompts} covers={[]} ready={false} open={open} list={suggesting ? finish.list : undefined}
            onEngage={() => { setEngaged(true); onEngage(); }} onOpen={kind => { finish.stop(); setOpen(open === kind ? null : kind as Kind); }} onText={next => { onText(next); finish.start(); setOpen(null); }}>
            {text && <button type="button" className={styles.clear} aria-label="Clear" onClick={() => { write(""); setOpen(null); field.current?.focus(); }}>×</button>}</SearchBox>
        {suggesting && <SuggestionPanel id={finish.id} items={suggestions.items} typed={suggestions.typed} active={finish.active} onPick={item => pick(item.value)} />}
        {open && <div ref={panel} id="search-option-panel" role="group" aria-label={open === "printing" ? "Your sets" : `Your ${state.toLowerCase()}s`} data-option={open} className={choiceStyles.panel}>
            <div className={choiceStyles.head}><p>{open === "printing" ? "Your sets" : `Your ${state.toLowerCase()}s`}</p>
                {open === "condition" && <button type="button" className={choiceStyles.any} aria-pressed={!said("condition")} onClick={() => choose("condition", "")}>Any {state.toLowerCase()}</button>}
                <button type="button" className={choiceStyles.close} aria-label="Close options" onClick={close}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><path d="M4 10l4-4 4 4" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" /></svg></button></div>
            {open === "printing" ? <SavedSets sets={choices.sets} chosen={said("printing")} noun={noun} onPick={set => choose("printing", set)} />
                : <SavedStates states={choices.states} chosen={reading.states} onPick={value => choose("condition", value)} />}
        </div>}
    </form>;
}

/** The sets the person has cards from, each shown by one of them. */
function SavedSets({ sets, chosen, noun, onPick }: { sets: SavedChoice[]; chosen: string; noun: (count: number) => string; onPick: (set: string) => void }) {
    const fan = sets.flatMap(set => set.images.slice(0, 1)).slice(0, 3), only = (value: string) => value.toLowerCase() === chosen.toLowerCase();
    return <div className={pickStyles.picks} data-scroll="" style={{ "--n": Math.max(4, Math.min(8, sets.length + 1)) } as CSSProperties}>
        <button type="button" className={pickStyles.pick} data-any="" aria-pressed={!chosen} onClick={() => onPick("")}><span className={pickStyles.fan}>{fan.map(url => <SavedPhoto key={url} src={url} />)}</span><b>Any set</b><small>All {sets.length}</small></button>
        {sets.map(({ value, count, images }) => <button key={value} type="button" className={pickStyles.pick} aria-pressed={only(value)} onClick={() => onPick(value)}>
            {images[0] ? <SavedPhoto src={images[0]} className={pickStyles.picture} /> : <CardBack className={`${pickStyles.picture} ${pickStyles.back}`} />}<b>{value}</b><small>{noun(count)}</small></button>)}
    </div>;
}

/** The conditions and grades the person has, best first. */
function SavedStates({ states, chosen, onPick }: { states: SavedChoice[]; chosen: string[]; onPick: (state: string) => void }) {
    const rank = (state: string) => groupOf(state) === "Condition" ? WEAR.indexOf(state) : -Number(state.split(" ")[1]);
    const groups = GROUPS.map(group => ({ group, items: states.filter(({ value }) => groupOf(value) === group).sort((a, b) => rank(a.value) - rank(b.value)) })).filter(({ items }) => items.length);
    return <div className={styles.states}>{groups.map(({ group, items }) => <div key={group} role="group" aria-label={group}><p>{group}</p>
        <div>{items.map(({ value }) => <button key={value} type="button" aria-label={value} aria-pressed={chosen.includes(value)} onClick={() => onPick(value)}>{group === "Condition" ? value : value.slice(group.length + 1)}</button>)}</div></div>)}</div>;
}
