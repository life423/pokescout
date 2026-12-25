import { useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { useBack } from "../../back.ts";
import type { AccountState } from "../../api";
import type { MenuItem } from "./AccountMenu";
import styles from "./PhoneMenu.module.css";

/** Long enough to see the highlight reach the link that was picked. */
const PICK_MS = 220;
const linkAt = (event: PointerEvent) => {
    const link = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("[data-link]");
    return link ? Number(link.dataset.link) : null;
};

/** Makes the page unreachable, except the menu, its button and the tabs (`data-over-menu`), and returns the undo. */
function setAside(button: HTMLElement, screen: HTMLElement) {
    const aside: HTMLElement[] = [];
    for (let node = button; node !== document.body && node.parentElement; node = node.parentElement)
        for (const other of node.parentElement.children)
            if (other instanceof HTMLElement && other !== node && other !== screen && !other.inert && other.dataset.overMenu === undefined) { other.inert = true; aside.push(other); }
    return () => { for (const element of aside) element.inert = false; };
}

// The title's foil (--foil), as stops an SVG can use.
const FOIL = [["cyan", 0], ["mint", .22], ["gold", .42], ["pink", .62], ["lavender", .8], ["cyan", 1]] as const;

/** The phone's three-line menu. A circle behind the button spreads until it fills the screen and the links swing in from the left;
 * closing plays both backwards. A finger does what a mouse's hover does: the band follows it, and letting go on a link picks it. */
export function PhoneMenu({ account, balanceLine, items, onSignOut }: { account: NonNullable<AccountState["account"]>; balanceLine: string | null; items: MenuItem[]; onSignOut: () => void }) {
    const [open, setOpen] = useState(false), [picked, setPicked] = useState(false), [lit, setLit] = useState<number | null>(null);
    const [spot, setSpot] = useState({ left: 0, top: 0, reach: 1 });
    const button = useRef<HTMLButtonElement>(null), screen = useRef<HTMLDivElement>(null);
    const finger = useRef<{ id: number; onLink: boolean } | null>(null), picking = useRef(0), byKeyboard = useRef(false);
    const id = useId();
    const links: MenuItem[] = [...items, { label: "Sign out", onSelect: onSignOut }];

    const close = () => { clearTimeout(picking.current); setOpen(false); };
    const toggle = (keyboard: boolean) => {
        if (open) return close();
        const box = button.current!.getBoundingClientRect();
        const left = box.left + box.width / 2, top = box.top + box.height / 2;
        // Just past the farthest corner, so its whole journey is on screen. The circle itself is 38px across.
        const reach = 1.04 * Math.hypot(Math.max(left, innerWidth - left), Math.max(top, innerHeight - top)) / 19;
        setSpot({ left, top, reach });
        byKeyboard.current = keyboard;
        setPicked(false); setLit(null); setOpen(true);
    };
    const pick = (index: number) => {
        setLit(index);
        clearTimeout(picking.current);
        picking.current = window.setTimeout(() => {
            // The link goes away with the menu, so the focus moves to the button first: closing Settings returns it there.
            button.current?.focus({ preventScroll: true });
            setPicked(true); setOpen(false); links[index].onSelect();
        }, matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : PICK_MS);
    };

    useBack(open, close);
    useEffect(() => () => clearTimeout(picking.current), []);
    useEffect(() => {
        if (!open) return;
        const restore = setAside(button.current!, screen.current!), overflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        if (byKeyboard.current) screen.current!.querySelector("button")?.focus({ preventScroll: true });
        const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") { close(); button.current?.focus(); } };
        // The tabs stay in use over the menu; going to one puts it away.
        const onTab = (event: MouseEvent) => { if ((event.target as Element).closest("[data-over-menu] button")) close(); };
        document.addEventListener("keydown", onKey); document.addEventListener("click", onTab);
        return () => { document.removeEventListener("keydown", onKey); document.removeEventListener("click", onTab); document.body.style.overflow = overflow; restore(); };
    }, [open]);

    return <>
        {/* `detail` is 0 when a keyboard or a screen reader presses it; only they get the focus moved. */}
        <button ref={button} type="button" className={styles.button} aria-label="Menu" aria-expanded={open} data-picked={picked || undefined} onClick={event => toggle(event.detail === 0)}>
            <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true">
                <linearGradient id={`${id}title`} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="24" y2="4.2" spreadMethod="repeat">{FOIL.map(([color, offset]) => <stop key={offset} offset={offset} style={{ stopColor: `var(--foil-${color})` }} />)}</linearGradient>
                <mask id={`${id}lines`} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24"><path d="M3 12h18" /><path d="M3 12h18" /><path d="M3 12h18" /></mask>
                <g mask={`url(#${id}lines)`}><rect x="-24" y="-2" width="60" height="28" fill={`url(#${id}title)`} /></g>
            </svg></button>
        {createPortal(<div ref={screen} className={styles.screen} data-open={open || undefined}>
            <div className={styles.circle} style={{ left: spot.left, top: spot.top, "--reach": spot.reach } as CSSProperties} />
            <nav className={styles.panel} aria-label="Menu" style={{ "--links": links.length } as CSSProperties}
                onPointerDown={event => { if (event.pointerType === "mouse") return; const at = linkAt(event); finger.current = { id: event.pointerId, onLink: at !== null }; setLit(at); }}
                onPointerMove={event => { if (event.pointerId === finger.current?.id) setLit(linkAt(event)); }}
                onPointerUp={event => {
                    if (event.pointerId !== finger.current?.id) return;
                    const { onLink } = finger.current, at = linkAt(event);
                    finger.current = null;
                    // Sliding off the links lets go of them; a plain tap beside them closes the menu.
                    if (at !== null) pick(at); else if (onLink) setLit(null); else close();
                }}
                onPointerCancel={() => { finger.current = null; setLit(null); }}
                // A finger is handled above, so the browser mustn't add a click of its own.
                onTouchEnd={event => { if (event.cancelable) event.preventDefault(); }}
                onClick={event => { if (!(event.target as Element).closest("[data-link]")) close(); }}>
                <svg width="0" height="0" aria-hidden="true" style={{ position: "absolute" }}><linearGradient id={`${id}band`} className={styles.foil}><stop /><stop offset=".5" /><stop offset="1" /></linearGradient></svg>
                <ul className={styles.links}>{links.map((item, index) => <li key={item.label}>
                    <button type="button" className={styles.link} data-link={index} data-lit={lit === index || undefined} aria-current={item.current ? "page" : undefined} onClick={() => pick(index)}>
                        <span className={styles.name}>{item.label}</span>
                        <svg className={styles.plain} aria-hidden="true"><text x="50%" y="50%" dy=".35em">{item.label}</text></svg>
                        <svg className={styles.band} aria-hidden="true">
                            <mask id={`${id}cut${index}`} maskUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%"><rect width="100%" height="100%" fill="white" /><text x="50%" y="50%" dy=".35em" fill="black">{item.label}</text></mask>
                            <rect width="100%" height="100%" fill={`url(#${id}band)`} mask={`url(#${id}cut${index})`} />
                        </svg></button></li>)}</ul>
                <div className={styles.account}><p>{account.email}</p>{balanceLine && <p>{balanceLine}</p>}</div>
            </nav>
        </div>, document.body)}
    </>;
}
