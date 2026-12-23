import { useId, useRef, useState, type FormEvent } from "react";
import { AUCTION_WINDOWS, auctionWindow, MAX_AUCTION_HOURS, type AuctionWindow } from "../../../../shared/auctions/types.ts";
import styles from "./AuctionResults.module.css";

const hoursText = (hours: number) => `${hours} ${hours === 1 ? "hour" : "hours"}`;

/** How far ahead to look for auctions: two quick choices, or the person's own number of hours. */
export function WindowPicker({ hours, working, onChange }: { hours: AuctionWindow; working: boolean; onChange(hours: AuctionWindow): void }) {
    const [typed, setTyped] = useState<string | null>(null);
    const [invalid, setInvalid] = useState(false);
    const customButton = useRef<HTMLButtonElement>(null);
    const id = useId();
    const custom = !(AUCTION_WINDOWS as readonly number[]).includes(hours);
    const open = typed !== null;
    function close() { setTyped(null); setInvalid(false); }
    function submit(event: FormEvent) {
        event.preventDefault();
        const next = /^\d+$/.test(typed?.trim() ?? "") ? auctionWindow(Number(typed)) : null;
        if (next === null) { setInvalid(true); return; }
        close();
        customButton.current?.focus();
        if (next !== hours) onChange(next);
    }
    return <div className={styles.window}>
        <div className={styles.windows} role="group" aria-label="Ending within">
            {AUCTION_WINDOWS.map(option => <button key={option} type="button" aria-label={`Next ${option} hours`} aria-pressed={!open && hours === option}
                disabled={working || !open && hours === option} onClick={() => { close(); if (hours !== option) onChange(option); }}>
                <span className={styles.next}>Next</span>{option} hours</button>)}
            <button ref={customButton} type="button" aria-label={custom ? `Next ${hoursText(hours)}. Change` : "Custom hours"} aria-expanded={open} aria-controls={open ? id : undefined}
                aria-pressed={open || custom} disabled={working} onClick={() => open ? close() : setTyped(custom ? String(hours) : "")}>
                {custom && !open ? <><span className={styles.next}>Next</span>{hoursText(hours)}</> : "Custom"}</button>
        </div>
        {open && <form id={id} className={styles.customHours} onSubmit={submit} noValidate
            onKeyDown={event => { if (event.key === "Escape") { event.stopPropagation(); close(); customButton.current?.focus(); } }}>
            <label htmlFor={`${id}-hours`}>Ending in the next</label>
            <input id={`${id}-hours`} autoFocus inputMode="numeric" autoComplete="off" maxLength={3} value={typed} placeholder="24"
                aria-invalid={invalid} aria-describedby={`${id}-help`} onFocus={event => event.target.select()}
                onChange={event => { setTyped(event.target.value); setInvalid(false); }} />
            <span aria-hidden="true">hours</span>
            <button type="submit" className={styles.primary} disabled={working}>Search</button>
            <p id={`${id}-help`} role={invalid ? "alert" : undefined} className={invalid ? styles.caution : undefined}>
                {invalid ? `Enter a whole number from 1 to ${MAX_AUCTION_HOURS}.` : `1 to ${MAX_AUCTION_HOURS} hours (10 days)`}</p>
        </form>}
    </div>;
}
