import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useBack } from "../../back.ts";
import { PAGE_ICONS, SOLID_ICONS } from "../../page-icons.tsx";
import type { MenuItem } from "../account/AccountMenu";
import { HISTORY_NAME } from "../history/words.ts";
import { LINK_ICONS } from "./HeaderLinks";
import styles from "./PhoneDock.module.css";

export interface DockTab { view: keyof typeof PAGE_ICONS; short: string }

const ICONS: Record<string, ReactNode> = {
    ...LINK_ICONS,
    [HISTORY_NAME]: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
    Flip: PAGE_ICONS.flip,
    Movers: PAGE_ICONS.movers,
    Account: <><circle cx="12" cy="8.5" r="4" /><path d="M4.5 20c.8-3.8 3.7-5.5 7.5-5.5s6.7 1.7 7.5 5.5" /></>,
};
/** The phone's Prices tab pairs the card guide with a scan line. */
function PricesIcon({ active }: { active: boolean }) {
    return <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true">
        <path d="M2 7V4a2 2 0 0 1 2-2h3m10 0h3a2 2 0 0 1 2 2v3m0 10v3a2 2 0 0 1-2 2h-3M7 22H4a2 2 0 0 1-2-2v-3" />
        <rect x="7" y="5" width="10" height="14" rx="1.8" fill={active ? "currentColor" : "none"} fillOpacity=".22" />
        <path d="M4 12h16" />
    </svg>;
}

/** Three lines that turn into an X. */
function MenuIcon() {
    return <svg className={styles.menuIcon} viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h16" /><path d="M4 12h16" /><path d="M4 12h16" /></svg>;
}

/** The phone's bottom bar: the everyday pages, and Menu. Menu makes the bar itself grow upward into one sheet with the less-used pages
 * above the tabs, which never move and stay in use. It is always fully open or fully closed. Without an account to sign out of there is no menu. */
export function PhoneDock({ tabs, tab, onTab, items, onSignOut }: {
    tabs: DockTab[]; tab: string; onTab: (view: DockTab["view"]) => void; items: MenuItem[]; onSignOut: (() => void) | null;
}) {
    const [open, setOpen] = useState(false);
    const shell = useRef<HTMLDivElement>(null), fade = useRef<HTMLDivElement>(null), bar = useRef<HTMLDivElement>(null), menu = useRef<HTMLElement>(null), button = useRef<HTMLButtonElement>(null);
    const byKeyboard = useRef(false), menuId = useId();
    const close = () => setOpen(false);
    // On a page from the menu, Menu is the lit one, so the bar always says where you are.
    const onMenuPage = !tabs.some(item => item.view === tab);
    useBack(open, close);

    // Closed, only the bar and its shade show, however tall the phone's text size makes them.
    useLayoutEffect(() => {
        const fit = () => { for (const part of [shell.current, fade.current]) part?.style.setProperty("--bar", `${bar.current!.offsetHeight}px`); };
        fit();
        const resized = new ResizeObserver(fit);
        // Its padding counts too: a phone can report its gesture area after the page is up.
        resized.observe(bar.current!, { box: "border-box" });
        return () => resized.disconnect();
    }, []);

    // Open, the page behind it waits. A keyboard goes to the first page in the menu.
    useEffect(() => {
        if (!open) return;
        const aside: HTMLElement[] = [], overflow = document.body.style.overflow;
        for (let node: HTMLElement = shell.current!; node !== document.body && node.parentElement; node = node.parentElement)
            for (const other of node.parentElement.children)
                if (other instanceof HTMLElement && other !== node && !other.inert && other.dataset.dock === undefined) { other.inert = true; aside.push(other); }
        document.body.style.overflow = "hidden";
        menu.current!.scrollTop = 0;
        if (byKeyboard.current) menu.current!.querySelector("button")?.focus({ preventScroll: true });
        const onKey = (event: globalThis.KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); button.current?.focus(); } };
        document.addEventListener("keydown", onKey);
        return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = overflow; for (const element of aside) element.inert = false; };
    }, [open]);

    const onKeyDown = (event: KeyboardEvent) => {
        if (!open) return;
        const step = (among: HTMLElement[], by: number) => { event.preventDefault(); among[(among.indexOf(document.activeElement as HTMLElement) + by + among.length) % among.length]?.focus(); };
        const all = [...shell.current!.querySelectorAll<HTMLElement>("button")];
        if (event.key === "Tab" && document.activeElement === (event.shiftKey ? all[0] : all.at(-1))) step(all, event.shiftKey ? -1 : 1);
        if ((event.key === "ArrowDown" || event.key === "ArrowUp") && menu.current!.contains(document.activeElement)) step([...menu.current!.querySelectorAll<HTMLElement>("button")], event.key === "ArrowDown" ? 1 : -1);
    };
    const row = (item: MenuItem) => <button type="button" className={styles.row} aria-current={item.current ? "page" : undefined}
        /* The row goes away with the menu, so the focus moves to the button first: closing Settings returns it there. */
        onClick={() => { button.current?.focus({ preventScroll: true }); close(); item.onSelect(); }}>
        <svg viewBox="0 0 24 24" aria-hidden="true">{ICONS[item.label]}</svg>{item.label}
    </button>;

    return <>
        <div ref={fade} className={styles.fade} data-dock="" aria-hidden="true" />
        <div className={styles.scrim} data-dock="" data-open={open || undefined} aria-hidden="true" onClick={close} />
        <div ref={shell} className={styles.shell} data-dock-shell="" data-open={open || undefined} onKeyDown={onKeyDown}>
            <nav ref={menu} id={menuId} className={styles.menu} aria-label="Menu" inert={!open} aria-hidden={!open}>
                <ul className={styles.rows}>
                    {items.map(item => <li key={item.label}>{row(item)}</li>)}
                    {onSignOut && <li className={styles.apart}>{row({ label: "Sign out", onSelect: onSignOut })}</li>}
                </ul>
            </nav>
            <div ref={bar} className={styles.bar} style={{ gridTemplateColumns: `${tabs.length}fr${onSignOut ? " 1fr" : ""}` }}>
                <nav className={styles.tabs} aria-label="Workspace" data-section={tabs.some(item => item.view === tab) ? tab : undefined}>
                    {tabs.map(item => <button key={item.view} type="button" className={styles.tab} aria-current={tab === item.view ? "page" : undefined} onClick={() => { close(); onTab(item.view); }}>
                        {item.view === "value" ? <PricesIcon active={tab === item.view} /> :
                            <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true">{(tab === item.view && SOLID_ICONS[item.view]) || PAGE_ICONS[item.view]}</svg>}
                        <span>{item.view === "value" ? "Prices" : item.short}</span>
                    </button>)}
                </nav>
                {/* `detail` is 0 when a keyboard or a screen reader presses it; only they get the focus moved. */}
                {onSignOut && <button ref={button} type="button" className={`${styles.tab} ${styles.toggle}`} data-here={onMenuPage || undefined} aria-label={open ? "Close menu" : "Open menu"} aria-expanded={open} aria-controls={menuId}
                    onClick={event => { byKeyboard.current = event.detail === 0; setOpen(value => !value); }}><MenuIcon /><span>{open ? "Close" : "Menu"}</span></button>}
            </div>
        </div>
    </>;
}
