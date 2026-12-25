import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useBack } from "../../back.ts";
import { OPEN_ICONS, PAGE_ICONS } from "../../page-icons.tsx";
import type { MenuItem } from "../account/AccountMenu";
import { HISTORY_NAME } from "../history/words.ts";
import { LINK_ICONS } from "./HeaderLinks";
import styles from "./PhoneDock.module.css";

export interface DockTab { view: keyof typeof PAGE_ICONS; short: string }

const ICONS: Record<string, ReactNode> = {
    ...LINK_ICONS,
    [HISTORY_NAME]: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
    Movers: PAGE_ICONS.movers,
};
// The title's foil (--foil), as stops an SVG can use.
const FOIL = [["cyan", 0], ["mint", .22], ["gold", .42], ["pink", .62], ["lavender", .8], ["cyan", 1]] as const;

/** Three lines that turn into an X. The foil lies across the whole icon and the lines are a window onto it; open, they turn cyan. */
function MenuIcon() {
    const id = useId();
    return <svg className={styles.menuIcon} viewBox="0 0 24 24" aria-hidden="true">
        <linearGradient id={`${id}foil`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="24" y2="4">{FOIL.map(([color, offset]) => <stop key={offset} offset={offset} style={{ stopColor: `var(--foil-${color})` }} />)}</linearGradient>
        <mask id={`${id}lines`} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path d="M4 12h16" /><path d="M4 12h16" /><path d="M4 12h16" /></mask>
        <g mask={`url(#${id}lines)`}><rect width="24" height="24" fill={`url(#${id}foil)`} /><rect className={styles.lit} width="24" height="24" /></g>
    </svg>;
}

/** The phone's bottom bar: the everyday pages, and Menu. Menu makes the bar itself grow upward into one card with the less-used pages
 * above the tabs, which never move and stay in use. It is always fully open or fully closed. Without an account there is no menu. */
export function PhoneDock({ tabs, tab, onTab, items, account, balanceLine, onSignOut }: {
    tabs: DockTab[]; tab: string; onTab: (view: DockTab["view"]) => void; items: MenuItem[]; account: string | null; balanceLine: string | null; onSignOut: () => void;
}) {
    const [open, setOpen] = useState(false);
    const shell = useRef<HTMLDivElement>(null), bar = useRef<HTMLDivElement>(null), menu = useRef<HTMLElement>(null), button = useRef<HTMLButtonElement>(null);
    const byKeyboard = useRef(false), menuId = useId();
    const close = () => setOpen(false);
    useBack(open, close);

    // Closed, only the bar shows, however tall the phone's text size makes it.
    useLayoutEffect(() => {
        const fit = () => shell.current?.style.setProperty("--bar", `${bar.current!.offsetHeight}px`);
        fit();
        const resized = new ResizeObserver(fit);
        resized.observe(bar.current!);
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
    const row = (item: MenuItem, look = "") => <button type="button" className={`${styles.row} ${look}`} aria-current={item.current ? "page" : undefined}
        /* The row goes away with the menu, so the focus moves to the button first: closing Settings returns it there. */
        onClick={() => { button.current?.focus({ preventScroll: true }); close(); item.onSelect(); }}>
        {item.label}<span className={styles.tile}><svg viewBox="0 0 24 24" aria-hidden="true">{ICONS[item.label]}</svg></span>
    </button>;

    return <>
        <div className={styles.fade} data-dock="" aria-hidden="true" />
        <div className={styles.scrim} data-dock="" data-open={open || undefined} aria-hidden="true" onClick={close} />
        <div ref={shell} className={styles.shell} data-dock-shell="" data-open={open || undefined} onKeyDown={onKeyDown}>
            <nav ref={menu} id={menuId} className={styles.menu} aria-label="Menu" inert={!open} aria-hidden={!open}>
                <p className={styles.account}><span>{account}</span>{balanceLine && <span>{balanceLine}</span>}</p>
                <ul className={styles.rows}>
                    {items.map(item => <li key={item.label}>{row(item)}</li>)}
                    <li className={styles.apart}>{row({ label: "Sign out", onSelect: onSignOut }, styles.signOut)}</li>
                </ul>
            </nav>
            <div ref={bar} className={styles.bar} style={{ gridTemplateColumns: `${tabs.length}fr${account ? " 1fr" : ""}` }}>
                <nav className={styles.tabs} aria-label="Workspace" data-section={tabs.some(item => item.view === tab) ? tab : undefined}>
                    {tabs.map(item => <button key={item.view} type="button" className={styles.tab} aria-current={tab === item.view ? "page" : undefined} onClick={() => { close(); onTab(item.view); }}>
                        <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true">{tab === item.view && OPEN_ICONS[item.view] || PAGE_ICONS[item.view]}</svg><span>{item.short}</span>
                    </button>)}
                </nav>
                {/* `detail` is 0 when a keyboard or a screen reader presses it; only they get the focus moved. */}
                {account && <button ref={button} type="button" className={`${styles.tab} ${styles.toggle}`} aria-label={open ? "Close menu" : "Open menu"} aria-expanded={open} aria-controls={menuId}
                    onClick={event => { byKeyboard.current = event.detail === 0; setOpen(value => !value); }}><MenuIcon /><span>{open ? "Close" : "Menu"}</span></button>}
            </div>
        </div>
    </>;
}
