import type { MenuItem } from "./AccountMenu";
import { PAGE_ICONS } from "../page-icons.tsx";
import styles from "./HeaderLinks.module.css";

const ICONS: Record<string, React.ReactNode> = {
    History: PAGE_ICONS.history,
    "Training photos": <><rect x="3.5" y="4.5" width="17" height="15" rx="2.5" /><circle cx="9" cy="10" r="1.6" /><path d="m5 18 5-5 3 3 3-3 4 4" /></>,
    Admin: <><path d="M12 3 5 6v5.5c0 4.4 2.9 7.8 7 9.5 4.1-1.7 7-5.1 7-9.5V6z" /><path d="m9 12 2.2 2.2 4-4.2" /></>,
    Settings: <><path d="M4 7h9M19 7h1M4 17h1M11 17h9" /><circle cx="16" cy="7" r="2.6" /><circle cx="8" cy="17" r="2.6" /></>,
    "Sign out": <><path d="M14 4H6.5A1.5 1.5 0 0 0 5 5.5v13A1.5 1.5 0 0 0 6.5 20H14" /><path d="M10 12h10.5M17 8.5l3.5 3.5-3.5 3.5" /></>,
};
/** The right end of the top bar on wide screens: what the three-line menu holds elsewhere, one click away.
 * Laptops show the icons, each with its name on hover and focus; larger screens show the names. */
export function HeaderLinks({ items }: { items: MenuItem[] }) {
    return <nav className={styles.links} aria-label="Tools and account">
        {items.map(item => <button key={item.label} type="button" className={styles.link} aria-current={item.current ? "page" : undefined} onClick={item.onSelect}>
            <svg className={styles.icon} viewBox="0 0 24 24" aria-hidden="true">{ICONS[item.label]}</svg><span className={styles.name}>{item.label}</span>
        </button>)}
    </nav>;
}
