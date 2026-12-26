import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { entryState, pushEntry, useBack } from "../../back.ts";
import { cardLine, displayName, gradeCondition, filterGrades, GRADE_SORTS, MAX_TITLE_LENGTH, renameTitle, savedGrade, SORT_LABELS, type GradeSort, type SavedGrade } from "../../../../shared/collection/saved-grade.ts";
import { PHOTO_GRADES_SHOWN } from "../../../../shared/photo-grades.ts";
import { SwipeRow } from "../put-away/SwipeRow.tsx";
import { ArchivedTag, ArchiveTitle, usePutAway, type PutAwayActions } from "../put-away/usePutAway.tsx";
import { SavedSearch } from "../common/SavedSearch.tsx";
import { GradePhoto } from "./GradePhoto.tsx";
import styles from "./MyGrades.module.css";

const formatGrade = (value: number | null) => value === null ? "–" : Number.isInteger(value) ? String(value) : value.toFixed(1);
const dateText = (iso: string, short: boolean) => new Date(iso).toLocaleDateString(undefined, short ? { month: "short", day: "numeric" } : { month: "short", day: "numeric", year: "numeric" });

/** What Back from an opened grade returns to: how far down the list was, what it showed, and its grades, so it is there at once. */
export interface GradesPlace { top: number; query: string; sort: GradeSort; grades?: SavedGrade[] }

/**
 * My grades: every saved grade, with search, sort, a menu per grade (Open, Rename, Grade again,
 * Archive, Delete) and Select for several at once. Archiving or deleting one does the same in Recent
 * cards, and a message offers Undo. The page owns loading and renaming; this calls back.
 */
export function MyGrades({ grades, loading = false, error = null, failed = false, onRetry, onOpen, onRename, onPutAway, onGradeAgain, onGradeNew, place }: {
    grades: readonly SavedGrade[];
    loading?: boolean;
    error?: string | null;
    /** The grades didn't come in. Any already here stay in view. */
    failed?: boolean;
    onRetry?: () => void;
    onOpen: (grade: SavedGrade) => void;
    onRename: (grade: SavedGrade, title: string | null) => Promise<void> | void;
    /** Saves what was archived, deleted or put back; Recent cards' own way when left out. */
    onPutAway?: Parameters<typeof usePutAway>[1]["save"];
    onGradeAgain: (grade: SavedGrade) => void;
    onGradeNew: () => void;
    place?: RefObject<GradesPlace>;
}) {
    const [query, setQuery] = useState(place?.current.query ?? ""), [sort, setSort] = useState<GradeSort>(place?.current.sort ?? "newest");
    useEffect(() => { if (place) Object.assign(place.current, { query, sort }); }, [place, query, sort]);
    const [selecting, setSelecting] = useState(false), [selected, setSelected] = useState<Set<string>>(new Set());
    const [menu, setMenu] = useState<string | null>(null), [renaming, setRenaming] = useState<string | null>(null);
    const list = useRef<HTMLElement>(null), page = useRef<HTMLDivElement>(null), [archive, setArchive] = useState(() => Boolean(entryState().gradeArchive));
    const away = usePutAway(page, { onView: archive ? undefined : openArchive, ...(onPutAway && { save: onPutAway }) });
    useBack(selecting, () => stopSelecting(), list);
    const [busy, setBusy] = useState(false), [actionError, setActionError] = useState<string | null>(null);
    const kept = grades.filter(grade => away.stateOf(grade) !== "deleted"), archived = kept.filter(grade => away.stateOf(grade) === "archived").length;
    // A search finds archived ones too, and says so. Otherwise each list has only its own.
    const mine = kept.filter(grade => archive ? away.stateOf(grade) === "archived" : Boolean(query.trim()) || away.stateOf(grade) !== "archived");
    const shown = filterGrades(mine, query, sort);
    // What the box can finish and offer: every grade the search looks through.
    const searched = archive ? mine : kept, cards = useMemo(() => searched.map(savedGrade), [searched.map(grade => grade.id).join(), grades]);
    const ids = useId();
    useEffect(() => { setSelected(previous => new Set([...previous].filter(id => grades.some(grade => grade.id === id)))); }, [grades]);

    function toggle(id: string) { setSelected(previous => { const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next; }); }
    async function run(action: () => Promise<void> | void, fallback: string) {
        setBusy(true); setActionError(null);
        try { await action(); return true; } catch (reason) { setActionError(reason instanceof Error ? reason.message : fallback); return false; } finally { setBusy(false); }
    }
    const stopSelecting = () => { setSelecting(false); setSelected(new Set()); };
    useEffect(() => {
        const back = () => { setArchive(Boolean(entryState().gradeArchive)); setQuery(""); stopSelecting(); setMenu(null); };
        window.addEventListener("popstate", back);
        return () => window.removeEventListener("popstate", back);
    }, []);
    /** A step of its own, so Back returns to My grades. */
    function openArchive() { pushEntry(window.location.href, { gradeArchive: true }); setArchive(true); setQuery(""); stopSelecting(); setMenu(null); window.scrollTo({ top: 0 }); }
    function putAway(to: "archived" | "deleted" | null) {
        const items = shown.filter(grade => selected.has(grade.id)).map(item);
        stopSelecting();
        away.act(items, to);
    }

    return <div ref={page} className={styles.page}>
        <div className={styles.head}>
            <div>
                {archive ? <><button type="button" className={styles.back} onClick={() => window.history.back()}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.5 5.5-6.5 6.5 6.5 6.5" /></svg>My grades</button><h1 className={styles.title}>Archived</h1></>
                    : <ArchiveTitle count={archived} landing={away.landing} onOpen={openArchive}><h1 className={styles.title}>My grades</h1></ArchiveTitle>}
                <p className={styles.lead}>{archive ? "Grades you put away. They stay here until you put them back or delete them." : "Every card you have graded, with its photos and notes."}</p>
            </div>
            <button type="button" className={styles.pill} onClick={onGradeNew}>Grade a card</button>
        </div>
        <section ref={list} className={styles.card} data-plain={!PHOTO_GRADES_SHOWN || undefined} aria-busy={loading || undefined}>
            {(archive ? mine : kept).length > 0 && <div className={styles.tools}>
                <div className={styles.finder}><SavedSearch text={query} onText={setQuery} cards={cards} label="Search my grades" placeholder={PHOTO_GRADES_SHOWN ? "Card, set or grade" : "Card, set or condition"} state={PHOTO_GRADES_SHOWN ? "Grade" : "Condition"} noun={count => `${count} grade${count === 1 ? "" : "s"}`} /></div>
                <label className={styles.visuallyHidden} htmlFor={`${ids}-s`}>Sort</label>
                <select id={`${ids}-s`} className={styles.sort} value={sort} onChange={event => setSort(event.target.value as GradeSort)}>
                    {GRADE_SORTS.map(value => <option key={value} value={value}>{SORT_LABELS[value]}</option>)}
                </select>
                <button type="button" className={styles.secondary} aria-pressed={selecting} onClick={() => { stopSelecting(); setSelecting(!selecting); setMenu(null); }}>{selecting ? "Cancel" : "Select"}</button>
            </div>}
            {selecting && <div className={styles.bulk} role="toolbar" aria-label="Selected grades">
                <span aria-live="polite">{selected.size} selected</span>
                <button type="button" className={styles.secondary} onClick={() => setSelected(selected.size === shown.length ? new Set() : new Set(shown.map(grade => grade.id)))}>{selected.size === shown.length && shown.length ? "Select none" : "Select all"}</button>
                <button type="button" className={styles.secondary} disabled={!selected.size} onClick={() => putAway(archive ? null : "archived")}>{archive ? "Put back" : "Archive"}</button>
                <button type="button" className={styles.danger} disabled={!selected.size} onClick={() => putAway("deleted")}>Delete</button>
            </div>}
            {error && <p className={styles.error} role="alert">{error}</p>}
            {failed && grades.length > 0 && <p className={styles.error} role="alert">Your newest grades didn't load. <button type="button" className={styles.secondary} onClick={onRetry}>Try again</button></p>}
            {actionError && <p className={styles.error} role="alert">{actionError}</p>}
            {loading && !grades.length ? <ul className={styles.rows} aria-label="Loading your grades">{[0, 1, 2].map(index => <li key={index} className={styles.skeleton} />)}</ul>
                : failed && !grades.length ? <div className={styles.empty} role="alert">
                    <p className={styles.emptyTitle}>Your grades didn't load</p>
                    <p>They're still saved. Check your connection and try again.</p>
                    <button type="button" className={styles.primary} onClick={onRetry}>Try again</button>
                </div>
                : archive && !mine.length ? <p className={styles.none}>Nothing archived. Grades you archive wait here.</p>
                : !kept.length ? <div className={styles.empty}>
                    <p className={styles.emptyTitle}>No grades yet</p>
                    <p>Each card you grade is saved here with its photos and notes.</p>
                    <button type="button" className={styles.primary} onClick={onGradeNew}>Grade a card</button>
                </div>
                : !shown.length ? <p className={styles.none}>{query.trim() ? `No grades match "${query}".` : "Every grade is in the archive."}</p>
                : <>
                    <div className={styles.thead} aria-hidden="true"><span /><span>Card</span>{PHOTO_GRADES_SHOWN && <><span>PSA</span><span>CGC</span></>}<span>Condition</span><span>Graded</span><span /></div>
                    <ul className={styles.rows}>
                        {shown.map(grade => <Row key={grade.id} grade={grade} away={away} tagged={!archive && away.stateOf(grade) === "archived"} selecting={selecting} checked={selected.has(grade.id)} menuOpen={menu === grade.id} renaming={renaming === grade.id} busy={busy}
                            onToggle={() => toggle(grade.id)} onOpen={() => onOpen(grade)} onMenu={open => setMenu(open ? grade.id : null)}
                            onRenameStart={() => { setMenu(null); setRenaming(grade.id); }} onRenameEnd={() => setRenaming(null)}
                            onRename={async title => { if (await run(() => onRename(grade, title), "The new name couldn't be saved.")) setRenaming(null); }}
                            onGradeAgain={() => { setMenu(null); onGradeAgain(grade); }} />)}
                    </ul>
                    <p className={styles.foot}>{mine.length} {archive ? "archived" : "saved"} grade{mine.length === 1 ? "" : "s"}{shown.length !== mine.length ? `, ${shown.length} shown` : ""}</p>
                </>}
        </section>
        {away.message}
    </div>;
}

const item = (grade: SavedGrade) => ({ id: grade.id, name: displayName(grade), archived: grade.archived });

function Row({ grade, away, tagged, selecting, checked, menuOpen, renaming, busy, onToggle, onOpen, onMenu, onRenameStart, onRenameEnd, onRename, onGradeAgain }: {
    grade: SavedGrade; away: PutAwayActions; /** Says it's archived, among ones that aren't. */ tagged: boolean; selecting: boolean; checked: boolean; menuOpen: boolean; renaming: boolean; busy: boolean;
    onToggle: () => void; onOpen: () => void; onMenu: (open: boolean) => void; onRenameStart: () => void; onRenameEnd: () => void;
    onRename: (title: string | null) => void; onGradeAgain: () => void;
}) {
    const name = displayName(grade), line = cardLine(grade);
    const condition = gradeCondition(grade) ?? "–";
    const put = (to: "archived" | "deleted" | null) => { onMenu(false); away.act([item(grade)], to); }, archived = away.stateOf(grade) === "archived";
    return <SwipeRow item={item(grade)} away={away} disabled={selecting || renaming} className={styles.slot}><div className={styles.row} data-checked={checked || undefined}>
        {selecting ? <label className={styles.check}><input type="checkbox" checked={checked} onChange={onToggle} /><span className={styles.visuallyHidden}>Select {name}</span></label>
            : <GradePhoto className={styles.thumb} src={grade.thumbnailUrl} alt="" />}
        <div className={styles.main}>{renaming ? <RenameField grade={grade} busy={busy} onSave={onRename} onCancel={onRenameEnd} />
            : <button type="button" className={styles.open} onClick={selecting ? onToggle : onOpen}>
                <span className={styles.name}>{name}</span>
                {tagged && <ArchivedTag />}
                {line && <span className={styles.metaSmall}>{line}</span>}
                <span className={styles.metaSmall}>{[PHOTO_GRADES_SHOWN && grade.condition && condition, dateText(grade.gradedAt, true)].filter(Boolean).join(" · ")}</span>
                <span className={styles.metaWide}>{grade.title && grade.card?.name ? `${grade.card.name} · ${line}` : line}</span>
            </button>}
        {PHOTO_GRADES_SHOWN && <><span className={styles.psa} data-covered><span className={styles.gradeNum}>{formatGrade(grade.psa)}</span><span className={styles.company}>PSA</span></span>
        <span className={styles.cgc}><span className={styles.gradeNum}>{formatGrade(grade.cgc)}</span></span></>}
        {!PHOTO_GRADES_SHOWN && <span className={styles.state} data-covered>{condition}</span>}</div>
        <span className={styles.cell}>{condition}</span>
        <span className={styles.cell} data-covered>{dateText(grade.gradedAt, false)}</span>
        {!selecting && <Menu name={name} open={menuOpen} onOpenChange={onMenu} items={[
            { label: "Open", action: () => { onMenu(false); onOpen(); } }, { label: "Rename", action: onRenameStart },
            { label: "Grade again", action: onGradeAgain }, { label: archived ? "Put back" : "Archive", action: () => put(archived ? null : "archived") }, { label: "Delete", action: () => put("deleted"), danger: true },
        ]} />}
    </div></SwipeRow>;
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
