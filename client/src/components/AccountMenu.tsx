import { useEffect, useRef, useState } from "react";
import type { AccountState } from "../api";
import styles from "./AccountMenu.module.css";

export interface MenuItem { label: string; onSelect: () => void; current?: boolean }
// The signed-in account, top right: email, today's searches, the less-used pages (Sniper, Admin, Settings) and Sign out.
export function AccountMenu({ account, balanceLine, items = [], onSignOut }: { account: NonNullable<AccountState["account"]>; balanceLine: string | null; items?: MenuItem[]; onSignOut: () => void }) {
    const [open, setOpen] = useState(false);
    const root = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (!open) return;
        const close = (event: Event) => { if (event instanceof KeyboardEvent ? event.key === "Escape" : !root.current?.contains(event.target as Node)) setOpen(false); };
        document.addEventListener("pointerdown", close); document.addEventListener("keydown", close);
        return () => { document.removeEventListener("pointerdown", close); document.removeEventListener("keydown", close); };
    }, [open]);
    const initial = (account.name ?? account.email).trim().charAt(0).toUpperCase();
    // The Google profile photo when there is one; the initial if there is none or it fails to load.
    const [photoFailed, setPhotoFailed] = useState(false);
    useEffect(() => setPhotoFailed(false), [account.picture]);
    const photo = account.picture && !photoFailed ? account.picture : null;
    return <div ref={root} className={styles.root}>
        <button type="button" className={styles.avatar} aria-label={`Account: ${account.email}`} aria-expanded={open} aria-haspopup="true" onClick={() => setOpen(value => !value)}>
            {photo ? <img className={styles.photo} src={photo} alt="" referrerPolicy="no-referrer" onError={() => setPhotoFailed(true)} /> : initial}</button>
        {open && <div className={styles.menu}>
            <p className={styles.email}>{account.email}</p>
            {balanceLine && <p className={styles.balance}>{balanceLine}</p>}
            {items.length > 0 && <div className={styles.items}>{items.map(item => <button key={item.label} type="button" className={styles.item} aria-current={item.current ? "page" : undefined}
                onClick={() => { setOpen(false); item.onSelect(); }}>{item.label}</button>)}</div>}
            <button type="button" className={styles.signOut} onClick={() => { setOpen(false); onSignOut(); }}>Sign out</button>
        </div>}
    </div>;
}
