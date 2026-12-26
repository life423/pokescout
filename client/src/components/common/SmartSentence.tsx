import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useBack } from "../../back.ts";
import type { ChoiceKind } from "../find/search-fields.ts";
import styles from "./SmartSentence.module.css";

/** A word of a sentence that opens its choices, lit like the words the search box understands. `label` is what it stands for. */
export function SmartWord({ kind, label, value, open, onOpen }: { kind: Exclude<ChoiceKind, "type">; label: string; /** Nothing while it is still to be chosen. */ value: string; open: boolean; onOpen: () => void }) {
    return <button type="button" className={styles.button} data-kind={kind} aria-label={value ? `${label}: ${value}` : `Choose a ${label.toLowerCase()}`} aria-expanded={open} onClick={onOpen}>
        <span key={value} className={styles.word} data-open={open || undefined}>{value || label.toLowerCase()}</span></button>;
}

/** What a page is about, as a sentence whose lit words change it. A word's choices open right under the sentence, over the page,
 * so nothing moves; choosing, a tap elsewhere, Escape and Back put them away. With `brief`, the sentence stays at the top in
 * those few words once it has scrolled past, and its words work there too. */
export function SmartSentence({ choices, onClose, brief, children }: { /** The open word's choices. */ choices: ReactNode; onClose: () => void; brief?: ReactNode; children: ReactNode }) {
    const bar = useRef<HTMLDivElement>(null), mark = useRef<HTMLDivElement>(null), open = Boolean(choices), wasOpen = useRef(false);
    const [past, setPast] = useState(false), short = past && Boolean(brief);
    useEffect(() => {
        const watch = new IntersectionObserver(([entry]) => setPast(!entry!.isIntersecting && entry!.boundingClientRect.top < 0));
        watch.observe(mark.current!);
        return () => watch.disconnect();
    }, []);
    useBack(open, onClose, bar);
    useEffect(() => {
        // The choice just used is gone, so the focus goes back to its word.
        const last = wasOpen.current;
        wasOpen.current = open;
        if (!open) { if (last && document.activeElement === document.body) bar.current?.querySelector<HTMLElement>(`[data-now] [data-last]`)?.focus({ preventScroll: true }); return; }
        for (const word of bar.current!.querySelectorAll("button[aria-expanded]")) word.toggleAttribute("data-last", word.getAttribute("aria-expanded") === "true");
        const away = (event: PointerEvent) => { if (!bar.current?.contains(event.target as Node)) onClose(); };
        document.addEventListener("pointerdown", away);
        return () => document.removeEventListener("pointerdown", away);
    }, [open, onClose]);
    const keys = (event: KeyboardEvent) => {
        if (event.key !== "Escape" || !open) return;
        event.preventDefault();
        bar.current?.querySelector<HTMLElement>('[data-now] [aria-expanded="true"]')?.focus({ preventScroll: true });
        onClose();
    };
    return <>
        <div ref={mark} className={styles.mark} aria-hidden="true" />
        <div ref={bar} className={styles.bar} data-sticks={brief ? "" : undefined} data-short={short || undefined} onKeyDown={keys}>
            <p className={styles.sentence} data-now={short ? undefined : ""} inert={short}>{children}</p>
            {short && <div className={styles.brief} data-now="">{brief}</div>}
            {open && <div className={styles.choices}>{choices}</div>}
        </div>
    </>;
}
