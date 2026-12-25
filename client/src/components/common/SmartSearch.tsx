import { useId, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import type { CardPrinting } from "../../../../shared/card-sets.ts";
import { wordFields, wordsFor, withWords } from "../../../../shared/search-words.ts";
import { editionsOf, isTwoEditionSet } from "../../../../shared/catalog-photo.ts";
import { useBack } from "../../back.ts";
import { usePhone } from "../../phone.ts";
import { useCardPeek } from "../find/card-peek.ts";
import { useCardSets } from "../find/card-sets.ts";
import { choiceText, fieldsFromWords, initialSearch, type ChoiceKind, type SearchInput } from "../find/search-fields.ts";
import { coverImages, onlySet } from "../find/set-picks.ts";
import type { Suggestion } from "../../../../shared/suggestions.ts";
import { useSetCards, useSuggesting, useSuggestions } from "./smart-suggest.ts";
import { readSmartWords } from "./smart-words.ts";
import { CardPicks, SuggestionPanel } from "./CardPicks.tsx";
import { SearchBox, type SearchPrompt } from "../find/SearchBox.tsx";
import { SearchChoices } from "../find/SearchChoices.tsx";
import type { ChosenSet } from "../find/SetPicks.tsx";
import choiceStyles from "../find/SearchChoices.module.css";
import styles from "./SmartSearch.module.css";

/** Find's living words for any other box that takes a card. The text is the whole request: every choice is written into it.
 * `sets` lets a set be searched on its own; `conditions` offers wear as well as grades; `editions` offers the edition. */
export function SmartSearch({ text, onText, onSearch, section, placeholder, label, sets = false, conditions = false, editions = false, answered = false, describedBy, onEmpty, children }: {
    text: string; onText: (text: string) => void; onSearch: (text: string) => void; section: "flip" | "value"; placeholder: string; label: string; sets?: boolean; conditions?: boolean; editions?: boolean; /** This text was looked up, and the page below has the choices it left open. */ answered?: boolean; /** The id of a note about what was typed. */ describedBy?: string; /** Searched with nothing typed. The box is in use by then. */ onEmpty?: () => void; /** The button. */ children: (ready: boolean) => ReactNode;
}) {
    const id = useId(), phone = usePhone(), finish = useSuggesting(), field = useRef<HTMLTextAreaElement>(null), form = useRef<HTMLFormElement>(null), panel = useRef<HTMLDivElement>(null);
    const [open, setOpen] = useState<ChoiceKind | null>(null);
    const { words, name, setOnly } = readSmartWords(text);
    const shown: SearchInput = { ...initialSearch, ...fieldsFromWords(wordFields(words)) };
    const cardSets = useCardSets(setOnly ? "" : name, open === "printing"), setCards = useSetCards(setOnly, open === "printing");
    const year = Number(/\b(?:19|20)\d\d\b/.exec(text)?.[0]) || undefined;
    const filled = !setOnly && !shown.set ? onlySet(cardSets.picks, { year, number: shown.number }) : "", set = shown.set || filled;
    const peek = useCardPeek(setOnly ? null : { name, set, number: shown.number }, open === "edition" || open === "condition" && shown.grader !== "raw");
    // Only while the name itself is being typed; a finished name has its details to offer instead.
    const suggestions = useSuggestions(finish.typing && !words.length ? text.trim() : "").filter(item => item.value.toLowerCase() !== text.trim().toLowerCase())
        // What this page searches most comes first: sets where a whole set can be searched, cards where it can't.
        .sort((a, b) => Number(b.kind === (sets ? "set" : "card")) - Number(a.kind === (sets ? "set" : "card")));
    const suggesting = finish.typing && !open && suggestions.length > 0 && !(cardSets.picks.some(pick => pick.exact));
    const close = () => { form.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus(); setOpen(null); };
    useBack(open !== null, close, panel);
    const prompts: SearchPrompt[] = [];
    if (name) {
        const add = (kind: SearchPrompt["kind"], promptLabel: string, value: string, unset?: string) => prompts.push({ kind, label: promptLabel, value, written: words.some(word => word.kind === kind), ...(unset && { open: unset }) });
        if (setOnly) prompts.push({ kind: "printing", label: "Card", value: "", written: false, ...(!sets && { open: "which card" }) });
        else if (filled) prompts.push({ kind: "printing", label: "Set", value: filled, written: false });
        else add("printing", "Set", choiceText("printing", shown));
        if (sets || !setOnly) add("condition", "Condition", choiceText("condition", shown), conditions ? undefined : "ungraded");
        if (editions && set && isTwoEditionSet(set) && editionsOf(set).length > 1) add("edition", "Edition", choiceText("edition", shown));
    }
    const covers = phone ? [] : setOnly ? setCards.cards.filter(card => card.image).slice(0, 3).map(card => card.image!) : coverImages(cardSets.picks, set, shown.number);
    const ready = Boolean(setOnly ? sets : name.length > 2);
    function write(next: string) { onText(next); finish.stop(); }
    function choose(kind: Exclude<ChoiceKind, "type">, changes: Partial<SearchInput>) { write(withWords(text, kind, wordsFor(kind, { ...shown, ...changes }))); }
    function chooseSet({ set: chosen, number, pick }: ChosenSet) {
        const renamed = pick && !pick.exact ? text.replace(name, pick.name) : text, kept = number ?? "";
        write(withWords(year && pick && year !== pick.year ? renamed.replace(String(year), "").trim() : renamed, "printing", wordsFor("printing", { set: chosen, number: kept })));
        close();
    }
    function chooseCard(card: CardPrinting | null) {
        if (card) write(text.replace(setOnly, `${card.name} ${setOnly} ${card.number}`));
        close();
    }
    /** A suggestion that already names one card is a finished request where only a price is asked; any other goes on in the box. */
    function suggest(item: Suggestion) {
        write(item.value);
        if (!sets && item.kind === "card" && /\d/.test(item.value)) onSearch(item.value); else field.current?.focus();
    }
    function submit(event: FormEvent) {
        event.preventDefault();
        if (suggesting && finish.active >= 0) { suggest(suggestions[finish.active]!); return; }
        finish.stop(); setOpen(setOnly && !sets ? "printing" : null);
        if (!text.trim()) { field.current?.focus(); onEmpty?.(); }
        else if (sets || !setOnly) onSearch([text, filled && !text.includes(filled) ? filled : ""].filter(Boolean).join(" "));
    }
    function keys(event: KeyboardEvent) {
        if (suggesting && event.target === field.current) finish.onKey(event, suggestions.length);
        else if (event.key === "Escape" && open && !event.nativeEvent.isComposing) { event.preventDefault(); close(); }
    }
    return <form ref={form} className={styles.form} data-section={section} role="search" noValidate onSubmit={submit} onKeyDown={keys} data-keyboard-top>
        <SearchBox boxRef={null} fieldRef={field} id={`${id}-text`} label={label} placeholder={placeholder} text={text} words={words} prompts={suggesting ? [] : answered ? prompts.filter(prompt => prompt.value) : prompts} covers={suggesting ? [] : covers} ready={ready && !suggesting} open={open} list={suggesting ? finish.list : undefined} describedBy={describedBy}
            onEngage={() => {}} onOpen={kind => { finish.stop(); setOpen(open === kind ? null : kind); }} onText={next => { onText(next); finish.start(); setOpen(null); }}>{children(ready)}</SearchBox>
        {suggesting && <SuggestionPanel id={finish.id} items={suggestions} typed={text.trim()} active={finish.active} onPick={suggest} />}
        {open === "printing" && setOnly ? <div ref={panel} id="search-option-panel" role="group" aria-label={`${setOnly} cards`} className={choiceStyles.panel}>
            <div className={choiceStyles.head}><p>{setOnly.replace(/^./, first => first.toUpperCase())} cards</p><button type="button" className={choiceStyles.close} aria-label="Close options" onClick={close}><svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16"><path d="M4 10l4-4 4 4" stroke="currentColor" strokeWidth="1.8" fill="none" strokeLinecap="round" /></svg></button></div>
            <CardPicks cards={setCards.choices} loading={setCards.loading} anyCard={sets ? "The most valuable" : undefined} onPick={chooseCard} /></div>
            : open && <SearchChoices sets={{ name: name.replace(/^./, first => first.toUpperCase()), picks: cardSets.picks, loading: cardSets.loading, chosen: set, onPick: chooseSet }} panelRef={panel} kind={open} onClose={close} shown={shown} card={peek.card} settled={peek.settled} choose={choose} gradesOnly={!conditions} />}
    </form>;
}
