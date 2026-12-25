import { useEffect, useRef, useState } from "react";
import { useBack } from "../../back.ts";
import type { AccountState } from "../../api";
import styles from "./AccountMenu.module.css";

export interface MenuItem { label: string; onSelect: () => void; current?: boolean }
// The three-line menu on tablets, top right, where the bar has no room for every page (App.tsx shows HeaderLinks on
// wide screens and PhoneDock on phones): email, today's searches, the less-used pages (Admin, Settings) and Sign out.
export function AccountMenu({ account, balanceLine, items = [], onSignOut }: { account: NonNullable<AccountState["account"]>; balanceLine: string | null; items?: MenuItem[]; onSignOut: () => void }) {
    const [open, setOpen] = useState(false);
    const root = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null);
    useBack(open, () => setOpen(false));
    useEffect(() => {
        if (!open) return;
        const close = (event: Event) => {
            if (event instanceof KeyboardEvent) { if (event.key === "Escape") { setOpen(false); button.current?.focus(); } }
            else if (!root.current?.contains(event.target as Node)) setOpen(false);
        };
        document.addEventListener("pointerdown", close); document.addEventListener("keydown", close);
        return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", close); };
    }, [open]);
    return <div ref={root} className={styles.root}>
        <button ref={button} type="button" className={styles.menuButton} aria-label="Menu" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(value => !value)}>
            <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M4 7h16M4 12h16M4 17h16" /></svg></button>
        {open && <div className={styles.menu}>
            <p className={styles.email}>{account.email}</p>
            {balanceLine && <p className={styles.balance}>{balanceLine}</p>}
            {items.length > 0 && <div className={styles.items}>{items.map(item => <button key={item.label} type="button" className={styles.item} aria-current={item.current ? "page" : undefined}
                /* The item goes away with the menu, so the focus moves to the button first: closing Settings returns it there. */
                onClick={() => { button.current?.focus({ preventScroll: true }); setOpen(false); item.onSelect(); }}>{item.label}</button>)}</div>}
            <button type="button" className={styles.signOut} onClick={() => { setOpen(false); onSignOut(); }}>Sign out</button>
        </div>}
    </div>;
}
