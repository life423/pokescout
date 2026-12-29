import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { request } from "../../api";
import { usePhone } from "../../phone";
import { CONDITION_CODES, CONDITION_NAMES, type ConditionCode } from "../../../../shared/photo-grade";
import { effectiveLabel, SLAB_GRADERS, validGrade, type RejectReason, type TrainingCrop, type TrainingLabel, type TrainingSummary } from "../../../../shared/training";
import styles from "./TrainingReview.module.css";

// The owner's review of training crops: one straightened card at a time, its label filled in from his
// folder hints and the model's guess, confirmed or fixed from the keyboard. Confirmed labels are ground truth.

type Filter = "review" | "confirmed" | "rejected" | "all";
const FILTERS: { value: Filter; label: string }[] = [
    { value: "review", label: "To review" }, { value: "confirmed", label: "Confirmed" }, { value: "rejected", label: "Rejected" }, { value: "all", label: "All" },
];
const REJECTS: { reason: RejectReason; label: string; key: string }[] = [
    { reason: "bad-crop", label: "Bad crop", key: "X" }, { reason: "not-a-card", label: "Not a card", key: "N" }, { reason: "duplicate", label: "Repeat", key: "D" },
];
const base = "/api/training";
/** A crop narrower than this (in pixels) shows corners and edges too coarsely to grade. */
const SMALL_CROP = 500;
const imageUrl = (crop: TrainingCrop) => `${base}/crops/${crop.sheetId}/${String(crop.index).padStart(2, "0")}/image`;
const message = (e: unknown) => e instanceof Error ? e.message : "Something went wrong.";
const matches = (crop: TrainingCrop, filter: Filter) => filter === "all" || (filter === "review" ? !crop.review : crop.review?.status === filter);
const NON_TEXT_INPUTS = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "file", "image", "color"]);
const INTERACTIVE = 'button, a[href], summary, [role="button"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], [role="tab"], [role="link"], [role="option"], [role="switch"], input[type="checkbox"], input[type="radio"], input[type="button"], input[type="submit"], input[type="reset"]';
const HIDDEN_TREE = '[inert], [aria-hidden="true"], [hidden]';
const typing = (target: EventTarget | null): target is HTMLElement => target instanceof HTMLElement && (target.isContentEditable || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target instanceof HTMLInputElement && !NON_TEXT_INPUTS.has(target.type));
const interactive = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest(INTERACTIVE));
const neutralFocus = (target: EventTarget | null) => target === null || target === window || target === document || target === document.body || target === document.documentElement;
const modalOrMenuOpen = () => [...document.querySelectorAll('[aria-modal="true"], dialog[open], [role="dialog"], [role="alertdialog"], [aria-haspopup][aria-expanded="true"]')]
    .some(element => !element.closest(HIDDEN_TREE));
const hintText = (crop: TrainingCrop) => [crop.hints.grader && crop.hints.grade ? `${crop.hints.grader} ${crop.hints.grade}` : null, crop.hints.condition, crop.hints.side,
    crop.hints.holder, crop.hints.card].filter(Boolean).join(" · ");

export function TrainingReview() {
    const phone = usePhone();
    const [crops, setCrops] = useState<TrainingCrop[] | null>(null);
    const [summary, setSummary] = useState<TrainingSummary | null>(null);
    const [error, setError] = useState("");
    const [filter, setFilter] = useState<Filter>("review");
    const [currentId, setCurrentId] = useState<string | null>(null);
    const [draft, setDraft] = useState<TrainingLabel | null>(null);
    const [saving, setSaving] = useState(false);
    const [notice, setNotice] = useState("");
    const [showPhoto, setShowPhoto] = useState(false);
    const pageRef = useRef<HTMLElement>(null);
    const gradeInput = useRef<HTMLInputElement>(null);

    const load = useCallback(async (signal?: AbortSignal) => {
        try {
            const [list, counts] = await Promise.all([request<{ crops: TrainingCrop[] }>(`${base}/crops`, { signal }), request<TrainingSummary>(`${base}/summary`, { signal })]);
            if (signal?.aborted) return;
            setCrops(list.crops); setSummary(counts); setError("");
        } catch (e) { if (!signal?.aborted) setError(message(e)); }
    }, []);
    useEffect(() => { const abort = new AbortController(); void load(abort.signal); return () => abort.abort(); }, [load]);

    const shown = useMemo(() => crops?.filter(crop => matches(crop, filter)) ?? [], [crops, filter]);
    const position = Math.max(0, shown.findIndex(crop => crop.id === currentId));
    const current = shown[position] ?? null;
    // Keep a current crop as the list changes; a new one starts from its effective label.
    useEffect(() => { if (shown.length && !shown.some(crop => crop.id === currentId)) setCurrentId(shown[0]!.id); }, [shown, currentId]);
    useEffect(() => { setDraft(current ? effectiveLabel(current) : null); setShowPhoto(false); }, [current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

    const go = useCallback((step: number) => {
        if (!shown.length) return;
        setCurrentId(shown[Math.min(shown.length - 1, Math.max(0, position + step))]!.id);
    }, [shown, position]);

    const save = useCallback(async (review: { status: "confirmed" } | { status: "rejected"; reason: RejectReason } | null) => {
        if (!current || !draft || saving) return;
        if (review?.status === "confirmed" && draft.holder === "slab" && draft.grade && !validGrade(draft.grade)) { setNotice("A grade is a whole number from 1 to 10, or a half grade such as 9.5."); return; }
        setSaving(true); setNotice("");
        // In "To review" the saved crop leaves the list, so the next one slides into place; elsewhere move on by one.
        const next = filter === "review" ? shown[position + 1]?.id ?? shown[position - 1]?.id ?? null : shown[position + 1]?.id ?? current.id;
        try {
            const body = review === null ? { review: null } : { review: review.status === "rejected" ? { ...draft, status: "rejected", reason: review.reason } : { ...draft, status: "confirmed", reason: null } };
            const { crop } = await request<{ crop: TrainingCrop }>(`${base}/crops/${current.sheetId}/${String(current.index).padStart(2, "0")}/review`,
                { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
            setCrops(list => list?.map(item => item.id === crop.id ? crop : item) ?? null);
            setSummary(counts => counts && {
                ...counts,
                confirmed: counts.confirmed + (crop.review?.status === "confirmed" ? 1 : 0) - (current.review?.status === "confirmed" ? 1 : 0),
                rejected: counts.rejected + (crop.review?.status === "rejected" ? 1 : 0) - (current.review?.status === "rejected" ? 1 : 0),
                toReview: counts.toReview + (crop.review ? 0 : 1) - (current.review ? 0 : 1),
            });
            if (review !== null && next) setCurrentId(next);
            setNotice(review === null ? "Review undone." : review.status === "confirmed" ? "Confirmed." : "Rejected.");
        } catch (e) { setNotice(message(e)); }
        finally { setSaving(false); }
    }, [current, draft, saving, filter, shown, position]);

    const set = useCallback((change: Partial<TrainingLabel>) => setDraft(value => value && { ...value, ...change }), []);
    const setCard = useCallback((change: Partial<TrainingLabel["card"]>) => setDraft(value => value && { ...value, card: { ...value.card, ...change } }), []);

    // Shortcuts for the open crop, except while a dialog/menu is open, focus is outside the review, or a control owns the key.
    useEffect(() => {
        function onKey(event: KeyboardEvent) {
            const section = pageRef.current;
            if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || !current || !draft || !section) return;
            if (section.closest(HIDDEN_TREE) || modalOrMenuOpen()) return;
            const active = document.activeElement;
            if (!neutralFocus(active) && (!(active instanceof Node) || !section.contains(active))) return;
            if (!neutralFocus(event.target) && (!(event.target instanceof Node) || !section.contains(event.target))) return;
            // Holding Enter must not submit the next crop through native form or button activation.
            if (event.repeat && event.key === "Enter") { event.preventDefault(); return; }
            const field = typing(event.target) ? event.target : typing(active) ? active : null;
            if (field) {
                if (event.key === "Escape") field.blur();
                return;
            }
            const key = event.key.toLowerCase();
            const checkOrRadio = (node: EventTarget | null) => node instanceof HTMLInputElement && (node.type === "checkbox" || node.type === "radio");
            if (key === "enter" && (checkOrRadio(event.target) || checkOrRadio(active))) { event.preventDefault(); return; }
            if (event.repeat || interactive(event.target) || interactive(active)) return;
            const conditions: Record<string, ConditionCode> = { "1": "NM", "2": "LP", "3": "MP", "4": "HP", "5": "DMG" };
            if (key === "enter") void save({ status: "confirmed" });
            else if (key === "arrowright" || key === "j") go(1);
            else if (key === "arrowleft" || key === "k") go(-1);
            else if (key === "f") set({ side: "front" });
            else if (key === "b") set({ side: "back" });
            else if (key === "r") set({ holder: "raw", grader: null, grade: null });
            else if (key === "s") { set({ holder: "slab", condition: null }); setTimeout(() => gradeInput.current?.focus()); }
            else if (conditions[key]) set({ condition: conditions[key], holder: "raw", grader: null, grade: null });
            else if (key === "x") void save({ status: "rejected", reason: "bad-crop" });
            else if (key === "n") void save({ status: "rejected", reason: "not-a-card" });
            else if (key === "d") void save({ status: "rejected", reason: "duplicate" });
            else if (key === "u" && current.review) void save(null);
            else if (key === "o") setShowPhoto(open => !open);
            else return;
            event.preventDefault();
        }
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [current, draft, go, save, set]);

    if (error) return <section className={styles.page}><p className={styles.error} role="alert">{error}</p><button type="button" className={styles.button} onClick={() => void load()}>Try again</button></section>;
    if (!crops || !summary) return <section className={styles.page} aria-busy="true"><p className={styles.muted}>Loading training photos…</p></section>;

    const header = <header className={styles.header}>
        <div>
            <h2>Training photos</h2>
            <p className={styles.muted}>{summary.folder
                ? <>{summary.crops} crops from {summary.sheets - summary.closeUps} photos · {summary.confirmed} confirmed · {summary.rejected} rejected{summary.inbox ? <> · <strong>{summary.inbox} new in the inbox</strong></> : null}</>
                : "No training folder on this computer. The review works on the computer that holds the training photos."}</p>
        </div>
        {summary.folder && <div className={styles.filters} role="group" aria-label="Show">
            {FILTERS.map(item => <button key={item.value} type="button" className={styles.filter} aria-pressed={filter === item.value} onClick={() => setFilter(item.value)}>
                {item.label}<span className={styles.count}>{item.value === "review" ? summary.toReview : item.value === "confirmed" ? summary.confirmed : item.value === "rejected" ? summary.rejected : summary.crops}</span>
            </button>)}
        </div>}
    </header>;

    // Hosted, there is no folder to add photos to, and the header already says where the review works.
    if (!summary.folder) return <section className={styles.page}>{header}</section>;
    if (!current || !draft) return <section className={styles.page}>{header}
        <div className={styles.empty}>
            <h3>{filter === "review" && summary.crops ? "Every crop is reviewed" : "Nothing here yet"}</h3>
            {phone ? <p className={styles.muted}>Photos are added on your computer. Open this page there to see how.</p>
                : <p className={styles.muted}>Drop photos into <code>{`${summary.folder}\\inbox`}</code>, optionally in a folder named for what you know (<code>psa-9</code>, <code>nm</code>, <code>base-set-charizard</code>), then run <code>npm run cards:intake</code>.</p>}
            {summary.inbox > 0 && <p><strong>{summary.inbox} photos are waiting in the inbox.</strong></p>}
        </div>
    </section>;

    const auto = current.auto, hints = hintText(current);
    const slab = draft.holder === "slab";
    return <section ref={pageRef} className={styles.page}>{header}
        <div className={styles.layout}>
            <figure className={styles.figure}>
                <div className={styles.imageFrame} data-kind={current.kind}>
                    <img key={current.id} src={showPhoto ? `${base}/sheets/${current.sheetId}/image` : imageUrl(current)} alt={showPhoto ? "The original photo" : `Crop ${position + 1}`} className={styles.image} />
                </div>
                <figcaption className={styles.caption}>
                    <span>{position + 1} of {shown.length}</span>
                    <span className={styles.source} title={current.source}>{current.source.split("/").pop()} · row {current.row}, card {current.column} · {current.width}×{current.height}</span>
                    <button type="button" className={styles.link} onClick={() => setShowPhoto(open => !open)} aria-pressed={showPhoto}>{showPhoto ? "Show the crop" : "Show the photo"} <kbd>O</kbd></button>
                </figcaption>
                <div className={styles.pager}>
                    <button type="button" className={styles.button} onClick={() => go(-1)} disabled={position === 0}><kbd>←</kbd> Previous</button>
                    <button type="button" className={styles.button} onClick={() => go(1)} disabled={position >= shown.length - 1}>Next <kbd>→</kbd></button>
                </div>
            </figure>

            <form className={styles.form} onSubmit={event => { event.preventDefault(); void save({ status: "confirmed" }); }} aria-label="Label">
                {(hints || current.duplicateOf || auto && !auto.wholeItem || current.review || Math.min(current.width, current.height) < SMALL_CROP) && <ul className={styles.notes}>
                    {current.review && <li data-tone={current.review.status}>{current.review.status === "confirmed" ? "Confirmed" : `Rejected: ${REJECTS.find(item => item.reason === current.review!.reason)?.label.toLowerCase()}`} <button type="button" className={styles.link} onClick={() => void save(null)}>Undo <kbd>U</kbd></button></li>}
                    {hints && <li data-tone="hint">From your folder: {hints}</li>}
                    {current.duplicateOf && <li data-tone="warn">Looks like a repeat shot of an earlier photo</li>}
                    {auto && !auto.wholeItem && <li data-tone="warn">The model thinks this isn't one whole card</li>}
                    {Math.min(current.width, current.height) < SMALL_CROP && <li data-tone="warn">Small crop ({current.width}×{current.height}): too little detail to grade from</li>}
                </ul>}

                <fieldset className={styles.group}>
                    <legend>Side</legend>
                    <div className={styles.segment}>
                        <button type="button" aria-pressed={draft.side === "front"} onClick={() => set({ side: "front" })}>Front <kbd>F</kbd></button>
                        <button type="button" aria-pressed={draft.side === "back"} onClick={() => set({ side: "back" })}>Back <kbd>B</kbd></button>
                    </div>
                </fieldset>
                <fieldset className={styles.group}>
                    <legend>Holder</legend>
                    <div className={styles.segment}>
                        <button type="button" aria-pressed={draft.holder === "raw"} onClick={() => set({ holder: "raw", grader: null, grade: null })}>Raw <kbd>R</kbd></button>
                        <button type="button" aria-pressed={slab} onClick={() => set({ holder: "slab", condition: null })}>Slab <kbd>S</kbd></button>
                    </div>
                </fieldset>

                {slab ? <fieldset className={styles.group}>
                    <legend>Grade on the label</legend>
                    <div className={styles.gradeRow}>
                        <div className={styles.segment}>
                            {SLAB_GRADERS.map(grader => <button key={grader} type="button" aria-pressed={draft.grader === grader} onClick={() => set({ grader })}>{grader}</button>)}
                        </div>
                        <input ref={gradeInput} className={styles.input} inputMode="decimal" aria-label="Grade" placeholder="Grade" value={draft.grade ?? ""} maxLength={4}
                            onChange={event => set({ grade: event.target.value.trim() || null })} aria-invalid={!!draft.grade && !validGrade(draft.grade)} />
                    </div>
                </fieldset> : <fieldset className={styles.group}>
                    <legend>Condition</legend>
                    <div className={styles.segment}>
                        {CONDITION_CODES.map((code, index) => <button key={code} type="button" title={CONDITION_NAMES[code]} aria-pressed={draft.condition === code}
                            onClick={() => set({ condition: code, holder: "raw" })}>{code} <kbd>{index + 1}</kbd></button>)}
                    </div>
                </fieldset>}

                <fieldset className={styles.group} disabled={draft.side === "back"}>
                    <legend>Card{draft.side === "back" ? " (not needed for a back)" : ""}</legend>
                    <div className={styles.cardFields}>
                        <label className={styles.wide}><span>Name</span><input className={styles.input} value={draft.card.name ?? ""} maxLength={100} placeholder={current.hints.card ? `Folder says: ${current.hints.card}` : "e.g. Charizard"}
                            onChange={event => setCard({ name: event.target.value || null })} /></label>
                        <label><span>Number</span><input className={styles.input} value={draft.card.number ?? ""} maxLength={30} placeholder="e.g. 4/102" onChange={event => setCard({ number: event.target.value || null })} /></label>
                        <label><span>Set</span><input className={styles.input} value={draft.card.set ?? ""} maxLength={100} placeholder="e.g. Base Set" onChange={event => setCard({ set: event.target.value || null })} /></label>
                        <label><span>Finish</span><select className={styles.input} value={draft.card.finish ?? ""} onChange={event => setCard({ finish: (event.target.value || null) as TrainingLabel["card"]["finish"] })}>
                            <option value="">Unknown</option><option value="holo">Holo</option><option value="reverse-holo">Reverse holo</option><option value="non-holo">Non-holo</option>
                        </select></label>
                        <label className={styles.check}><input type="checkbox" checked={draft.card.firstEdition === true} onChange={event => setCard({ firstEdition: event.target.checked })} /> 1st Edition</label>
                    </div>
                </fieldset>

                <div className={styles.actions}>
                    <button type="submit" className={styles.primary} disabled={saving}>Confirm <kbd>Enter</kbd></button>
                    <div className={styles.rejects}>
                        {REJECTS.map(item => <button key={item.reason} type="button" className={styles.button} disabled={saving}
                            onClick={() => void save({ status: "rejected", reason: item.reason })}>{item.label} <kbd>{item.key}</kbd></button>)}
                    </div>
                </div>
                <p className={styles.notice} role="status" aria-live="polite">{notice}</p>
                {auto && <p className={styles.muted}>{auto.source === "ai" ? `Filled in by the model${auto.costUsd ? ` ($${auto.costUsd.toFixed(4)})` : ""}` : "Filled in from the earlier photo label"}{hints ? ", with your folder's hints on top" : ""}. Check it before confirming.</p>}
                <details className={styles.keys}>
                    <summary>Keyboard shortcuts</summary>
                    <p>Enter confirms · ← → move · F/B side · R/S raw or slab · 1–5 NM to DMG · X bad crop · N not a card · D repeat shot · U undo · O original photo · Esc leaves a field</p>
                </details>
            </form>
        </div>
    </section>;
}
