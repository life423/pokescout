import { useRef, type CSSProperties, type MouseEvent, type ReactNode, type Ref } from "react";
import type { SearchWord } from "../../../../shared/search-words.ts";
import type { ChoiceKind } from "./search-fields.ts";
import sentence from "../common/SmartSentence.module.css";
import styles from "./SearchBox.module.css";

export interface SearchPrompt { kind: Exclude<ChoiceKind, "type">; label: string; value: string; /** Already a word in the box. */ written: boolean; /** What it says while open, when that isn't "any". */ open?: string }

/** The search box. Words it understands light up and open their choices when tapped; the details still open follow as
 * prompts. The textarea's own text is clear and the same text is drawn behind it, so typing and selecting stay native and the
 * box grows with its words. */
export function SearchBox({ boxRef, fieldRef, text, words, prompts, covers, ready, open, id = "card-name", label = "Card name", placeholder = "Try 1999 Charizard holo", list, describedBy, compact, topWhenLow, onText, onOpen, onEngage, children }: {
    /** Moves to the top of a very low screen while typing (see keyboard.ts). */ topWhenLow?: boolean;
    boxRef: Ref<HTMLDivElement>; fieldRef: { current: HTMLTextAreaElement | null }; text: string; words: SearchWord[]; prompts: SearchPrompt[]; /** What the search covers now, as cards. */ covers: string[]; /** There is enough to search. */ ready: boolean; open: ChoiceKind | null; id?: string; label?: string; placeholder?: string; /** The suggestions showing under the box, and the one the arrow keys are on. */ list?: { id: string; active?: string }; describedBy?: string; /** Smaller, for narrowing a list under it instead of starting a search. */ compact?: boolean;
    onText: (text: string) => void; onOpen: (kind: ChoiceKind, byKeyboard: boolean) => void; onEngage: () => void; children: ReactNode;
}) {
    const drawn = useRef<HTMLDivElement>(null);
    const wordAt = ({ clientX: x, clientY: y }: MouseEvent) => [...drawn.current?.querySelectorAll<HTMLElement>("[data-kind]") ?? []].find(word =>
        [...word.getClientRects()].some(box => x >= box.left && x <= box.right && y >= box.top - 4 && y <= box.bottom + 4))?.dataset.kind as ChoiceKind | undefined;
    const pieces: ReactNode[] = [];
    let at = 0;
    for (const { kind, start, end } of words) {
        pieces.push(text.slice(at, start), <span key={start} className={sentence.word} data-kind={kind} data-open={open === kind || undefined}>{text.slice(start, end)}</span>);
        at = end;
    }
    return <div ref={boxRef} className={styles.box} data-keyboard-top={topWhenLow ? "low" : undefined} data-ready={ready || undefined} data-compact={compact || undefined} data-covers={covers.length || undefined}>
        <span className={styles.glow} aria-hidden="true" />
        <div className={styles.request} onClick={event => { if (event.target === event.currentTarget) fieldRef.current?.focus(); }}>
            <label className={styles.field}><span className={styles.hidden}>{label}</span>
                <div ref={drawn} className={styles.drawn} aria-hidden="true">{pieces}{text.slice(at)}{/* The box is as tall as this layer, so an example that wraps at a large text size needs its room here. */}{text ? "\u200b" : <i>{placeholder}</i>}</div>
                <textarea id={id} ref={fieldRef} name={id} rows={1} enterKeyHint="search" autoComplete="off" placeholder={placeholder} maxLength={240} required value={text}
                    aria-autocomplete={list && "list"} aria-controls={list?.id} aria-activedescendant={list?.active} aria-describedby={describedBy}
                    onFocus={onEngage}
                    // A tap on a lit word opens its choices without the keyboard. While you type, a tap places the cursor as usual.
                    onMouseDown={event => { if (event.button === 0 && document.activeElement !== event.currentTarget) { const kind = wordAt(event); if (kind) { event.preventDefault(); onOpen(kind, false); } } }}
                    onClick={event => { const field = event.currentTarget; if (document.activeElement === field && field.selectionStart === field.selectionEnd) { const kind = wordAt(event); if (kind && kind !== open) onOpen(kind, false); } }}
                    onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); if (!event.repeat) event.currentTarget.form?.querySelector<HTMLButtonElement>("button[type=submit]")?.click(); } }}
                    onChange={event => onText(event.target.value.replace(/[\r\n]+/g, " "))} /></label>
            {prompts.length > 0 && <div className={styles.prompts}>{prompts.map(({ kind, label, value, written, open: unset }, index) => <button key={kind} type="button" className={styles.prompt}
                data-kind={kind} data-set={value ? "" : undefined} data-written={written || undefined} style={{ "--i": index } as CSSProperties}
                aria-label={value ? `${label} ${value}` : undefined} aria-expanded={open === kind} aria-controls="search-option-panel"
                onClick={event => onOpen(kind, event.detail === 0)}><span>{value || unset || `any ${label.toLowerCase()}`}</span></button>)}</div>}
        </div>
        {covers.length > 0 && <span className={styles.covers} aria-hidden="true">{covers.map(url => <img key={url} src={url} alt="" decoding="async" referrerPolicy="no-referrer" onError={event => { event.currentTarget.hidden = true; }} />)}</span>}
        {children}
    </div>;
}
