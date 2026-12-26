import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { useBack } from "../../back.ts";
import { cardLine, displayName, filterGrades, GRADE_SORTS, MAX_TITLE_LENGTH, renameTitle, SORT_LABELS, suggestGrades, type GradeSort, type SavedGrade } from "../../../../shared/collection/saved-grade.ts";
import { CONDITION_NAMES } from "../../../../shared/photo-grade.ts";
import { SuggestionPanel } from "../common/CardPicks.tsx";
import { useSuggesting } from "../common/smart-suggest.ts";
import { GradePhoto } from "./GradePhoto.tsx";
import styles from "./MyGrades.module.css";

const formatGrade = (value: number | null) => value === null ? "–" : Number.isInteger(value) ? String(value) : value.toFixed(1);
const dateText = (iso: string, short: boolean) => new Date(iso).toLocaleDateString(undefined, short ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });

/** What Back from an opened grade returns to: how far down the list was, and what it showed. */
export interface GradesPlace { top: number; query: string; sort: GradeSort }

/**
 * My grades: every saved grade, with search, sort, a menu per grade (Open, Rename, Grade again,
 * Delete) and Select for deleting several. Delete always asks first. The page owns loading and
 * saving; this calls back and shows what it's given.
 */
export function MyGrades({ grades, loading = false, error = null, onOpen, onRename, onDelete, onGradeAgain, onGradeNew, place }: {
    grades: readonly SavedGrade[];
    loading?: boolean;
    error?: string | null;
    onOpen: (grade: SavedGrade) => void;
    onRename: (grade: SavedGrade, title: string | null) => Promise<void> | void;
    onDelete: (ids: string[]) => Promise<void> | void;
    onGradeAgain: (grade: SavedGrade) => void;
    onGradeNew: () => void;
    place?: RefObject<GradesPlace>;
}) {
    const [query, setQuery] = useState(place?.current.query ?? ""), [sort, setSort] = useState<GradeSort>(place?.current.sort ?? "newest");
    useEffect(() => { if (place) Object.assign(place.current, { query, sort }); }, [place, query, sort]);
    const [selecting, setSelecting] = useState(false), [selected, setSelected] = useState<Set<string>>(new Set());
    const [menu, setMenu] = useState<string | null>(null), [renaming, setRenaming] = useState<string | null>(null);
    const list = useRef<HTMLElement>(null);
    useBack(selecting, () => { setSelecting(false); setSelected(new Set()); }, list);
    const [confirm, setConfirm] = useState<string[] | null>(null), [busy, setBusy] = useState(false), [actionError, setActionError] = useState<string | null>(null);
    const shown = useMemo(() => filterGrades(grades, query, sort), [grades, query, sort]);
    const finish = useSuggesting(), suggestions = useMemo(() => finish.typing ? suggestGrades(grades, query) : [], [finish.typing, grades, query]);
    function find(value: string) { setQuery(value); finish.stop(); }
    const ids = useId();
    useEffect(() => { setSelected(previous => new Set([...previous].filter(id => grades.some(grade => grade.id === id)))); }, [grades]);

    function toggle(id: string) { setSelected(previous => { const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next; }); }
    async function run(action: () => Promise<void> | void, fallback: string) {
        setBusy(true); setActionError(null);
        try { await action(); return true; } catch (reason) { setActionError(reason instanceof Error ? reason.message : fallback); return false; } finally { setBusy(false); }
    }
    async function remove(list: string[]) {
        if (await run(() => onDelete(list), "Those grades couldn't be deleted.")) { setConfirm(null); setSelecting(false); setSelected(new Set()); }
    }
    const confirmName = confirm?.length === 1 ? displayName(grades.find(grade => grade.id === confirm[0]) ?? grades[0]!) : null;

    return <div className={styles.page}>
        <div className={styles.head}>
            <div>
                <h1 className={styles.title}>My grades</h1>
                <p className={styles.lead}>Every card you have graded, with its photos and notes.</p>
            </div>
            <button type="button" className={styles.pill} onClick={onGradeNew}>Grade a card</button>
        </div>
        <section ref={list} className={styles.card} aria-busy={loading || undefined}>
            {grades.length > 0 && <div className={styles.tools}>
                <label className={styles.visuallyHidden} htmlFor={`${ids}-q`}>Search my grades</label>
                <div className={styles.finder}>
                    <input id={`${ids}-q`} type="search" className={styles.search} value={query} placeholder="Search by card or set" autoComplete="off" enterKeyHint="search"
                        role="combobox" aria-expanded={suggestions.length > 0} aria-autocomplete="list" aria-controls={finish.id} aria-activedescendant={finish.list.active}
                        onChange={event => { setQuery(event.target.value); finish.start(); }} onBlur={finish.stop}
                        onKeyDown={event => {
                            if (finish.onKey(event, suggestions.length) || event.key !== "Enter" || event.nativeEvent.isComposing) return;
                            event.preventDefault();
                            find(suggestions[finish.active]?.value ?? query);
                        }} />
                    {suggestions.length > 0 && <SuggestionPanel id={finish.id} items={suggestions} typed={query.trim()} active={finish.active} onPick={item => find(item.value)} />}
                </div>
                <label className={styles.visuallyHidden} htmlFor={`${ids}-s`}>Sort</label>
                <select id={`${ids}-s`} className={styles.sort} value={sort} onChange={event => setSort(event.target.value as GradeSort)}>
                    {GRADE_SORTS.map(value => <option key={value} value={value}>{SORT_LABELS[value]}</option>)}
                </select>
                <button type="button" className={styles.secondary} aria-pressed={selecting} onClick={() => { setSelecting(!selecting); setSelected(new Set()); setMenu(null); }}>{selecting ? "Cancel" : "Select"}</button>
            </div>}
            {selecting && <div className={styles.bulk} role="toolbar" aria-label="Selected grades">
                <span aria-live="polite">{selected.size} selected</span>
                <button type="button" className={styles.secondary} onClick={() => setSelected(selected.size === shown.length ? new Set() : new Set(shown.map(grade => grade.id)))}>{selected.size === shown.length && shown.length ? "Select none" : "Select all"}</button>
                <button type="button" className={styles.danger} disabled={!selected.size} onClick={() => setConfirm([...selected])}>Delete</button>
            </div>}
            {error && <p className={styles.error} role="alert">{error}</p>}
            {actionError && <p className={styles.error} role="alert">{actionError}</p>}
            {loading && !grades.length ? <ul className={styles.rows} aria-label="Loading your grades">{[0, 1, 2].map(index => <li key={index} className={styles.skeleton} />)}</ul>
                : !grades.length ? <div className={styles.empty}>
                    <p className={styles.emptyTitle}>No grades yet</p>
                    <p>Each card you grade is saved here with its photos and notes.</p>
                    <button type="button" className={styles.primary} onClick={onGradeNew}>Grade a card</button>
                </div>
                : !shown.length ? <p className={styles.none}>No grades match "{query}".</p>
                : <>
                    <div className={styles.thead} aria-hidden="true"><span /><span>Card</span><span>PSA</span><span>CGC</span><span>Condition</span><span>Graded</span><span /></div>
                    <ul className={styles.rows}>
                        {shown.map(grade => <Row key={grade.id} grade={grade} selecting={selecting} checked={selected.has(grade.id)} menuOpen={menu === grade.id} renaming={renaming === grade.id} busy={busy}
                            onToggle={() => toggle(grade.id)} onOpen={() => onOpen(grade)} onMenu={open => setMenu(open ? grade.id : null)}
                            onRenameStart={() => { setMenu(null); setRenaming(grade.id); }} onRenameEnd={() => setRenaming(null)}
                            onRename={async title => { if (await run(() => onRename(grade, title), "The new name couldn't be saved.")) setRenaming(null); }}
                            onGradeAgain={() => { setMenu(null); onGradeAgain(grade); }} onDelete={() => { setMenu(null); setConfirm([grade.id]); }} />)}
                    </ul>
                    <p className={styles.foot}>{grades.length} saved grade{grades.length === 1 ? "" : "s"}{shown.length !== grades.length ? `, ${shown.length} shown` : ""}</p>
                </>}
        </section>
        {confirm && <Confirm count={confirm.length} name={confirmName} busy={busy} onCancel={() => setConfirm(null)} onConfirm={() => void remove(confirm)} />}
    </div>;
}

function Row({ grade, selecting, checked, menuOpen, renaming, busy, onToggle, onOpen, onMenu, onRenameStart, onRenameEnd, onRename, onGradeAgain, onDelete }: {
    grade: SavedGrade; selecting: boolean; checked: boolean; menuOpen: boolean; renaming: boolean; busy: boolean;
    onToggle: () => void; onOpen: () => void; onMenu: (open: boolean) => void; onRenameStart: () => void; onRenameEnd: () => void;
    onRename: (title: string | null) => void; onGradeAgain: () => void; onDelete: () => void;
}) {
    const name = displayName(grade), line = cardLine(grade);
    const condition = grade.conditionName ?? (grade.condition ? CONDITION_NAMES[grade.condition] : "–");
    return <li className={styles.row} data-checked={checked || undefined}>
        {selecting ? <label className={styles.check}><input type="checkbox" checked={checked} onChange={onToggle} /><span className={styles.visuallyHidden}>Select {name}</span></label>
            : <GradePhoto className={styles.thumb} src={grade.thumbnailUrl} alt="" />}
        {renaming ? <RenameField grade={grade} busy={busy} onSave={onRename} onCancel={onRenameEnd} />
            : <button type="button" className={styles.open} onClick={selecting ? onToggle : onOpen}>
                <span className={styles.name}>{name}</span>
                <span className={styles.metaSmall}>{[line, grade.condition, dateText(grade.gradedAt, true)].filter(Boolean).join(" · ")}</span>
                <span className={styles.metaWide}>{grade.title && grade.card?.name ? `${grade.card.name} · ${line}` : line}</span>
            </button>}
        <span className={styles.psa}><span className={styles.gradeNum}>{formatGrade(grade.psa)}</span><span className={styles.company}>PSA</span></span>
        <span className={styles.cgc}><span className={styles.gradeNum}>{formatGrade(grade.cgc)}</span></span>
        <span className={styles.cell}>{condition}</span>
        <span className={styles.cell}>{dateText(grade.gradedAt, false)}</span>
        {!selecting && <Menu name={name} open={menuOpen} onOpenChange={onMenu} items={[
            { label: "Open", action: () => { onMenu(false); onOpen(); } }, { label: "Rename", action: onRenameStart },
            { label: "Grade again", action: onGradeAgain }, { label: "Delete", action: onDelete, danger: true },
        ]} />}
    </li>;
}

function RenameField({ grade, busy, onSave, onCancel }: { grade: SavedGrade; busy: boolean; onSave: (title: string | null) => void; onCancel: () => void }) {
    const [value, setValue] = useState(displayName(grade)), [error, setError] = useState<string | null>(null);
    const input = useRef<HTMLInputElement>(null), id = useId();
    useBack(true, onCancel, input);
    useEffect(() => { input.current?.select(); }, []);
    function save() { const result = renameTitle(grade, value); if (result.ok) onSave(result.title); else setError(result.error); }
    return <form className={styles.rename} onSubmit={event => { event.preventDefault(); save(); }}>
        <label className={styles.visuallyHidden} htmlFor={id}>New name</label>
        <input id={id} ref={input} value={value} maxLength={MAX_TITLE_LENGTH + 20} aria-invalid={!!error || undefined} aria-describedby={error ? `${id}-e` : undefined}
            onChange={event => { setValue(event.target.value); setError(null); }} onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); onCancel(); } }} />
        <button type="submit" className={styles.primarySmall} disabled={busy}>Save</button>
        <button type="button" className={styles.quiet} onClick={onCancel}>Cancel</button>
        {error && <span id={`${id}-e`} className={styles.fieldError}>{error}</span>}
    </form>;
}

function Menu({ name, open, onOpenChange, items }: { name: string; open: boolean; onOpenChange: (open: boolean) => void; items: { label: string; action: () => void; danger?: boolean }[] }) {
    const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null);
    useBack(open, () => { onOpenChange(false); trigger.current?.focus(); });
    useEffect(() => {
        if (!open) return;
        root.current?.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus();
        const away = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) onOpenChange(false); };
        document.addEventListener("pointerdown", away);
        return () => document.removeEventListener("pointerdown", away);
    }, [open, onOpenChange]);
    function keys(event: KeyboardEvent) {
        const list = [...(root.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? [])], at = list.indexOf(document.activeElement as HTMLButtonElement);
        if (event.key === "Escape" || event.key === "Tab") { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); trigger.current?.focus(); } onOpenChange(false); }
        else if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); list[(at + (event.key === "ArrowDown" ? 1 : list.length - 1)) % list.length]?.focus(); }
        else if (event.key === "Home" || event.key === "End") { event.preventDefault(); list[event.key === "Home" ? 0 : list.length - 1]?.focus(); }
    }
    return <div className={styles.menuWrap} ref={root} onKeyDown={keys}>
        <button type="button" ref={trigger} className={styles.more} aria-label={`More for ${name}`} aria-haspopup="menu" aria-expanded={open} onClick={() => onOpenChange(!open)}>
            <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><circle cx="4" cy="10" r="1.8" /><circle cx="10" cy="10" r="1.8" /><circle cx="16" cy="10" r="1.8" /></svg>
        </button>
        {open && <div className={styles.menu} role="menu" aria-label={name}>
            {items.map(item => <button key={item.label} type="button" role="menuitem" tabIndex={-1} className={item.danger ? styles.menuDanger : undefined} onClick={item.action}>{item.label}</button>)}
        </div>}
    </div>;
}

function Confirm({ count, name, busy, onCancel, onConfirm }: { count: number; name: string | null; busy: boolean; onCancel: () => void; onConfirm: () => void }) {
    const dialog = useRef<HTMLDialogElement>(null), id = useId();
    useBack(true, onCancel);
    useEffect(() => { const node = dialog.current; if (node && !node.open) node.showModal(); return () => node?.close(); }, []);
    return <dialog ref={dialog} className={styles.dialog} aria-labelledby={`${id}-t`} onCancel={event => { event.preventDefault(); onCancel(); }}>
        <h2 id={`${id}-t`}>{count === 1 ? `Delete ${name}?` : `Delete ${count} grades?`}</h2>
        <p>{count === 1 ? "Its grade, photos and notes are removed from My grades." : "Their grades, photos and notes are removed from My grades."} This can't be undone.</p>
        <div className={styles.dialogButtons}>
            <button type="button" className={styles.secondary} onClick={onCancel} autoFocus>Keep</button>
            <button type="button" className={styles.danger} disabled={busy} onClick={onConfirm}>{busy ? "Deleting…" : "Delete"}</button>
        </div>
    </dialog>;
}
