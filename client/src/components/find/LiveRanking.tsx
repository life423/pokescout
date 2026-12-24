import { Children, isValidElement, useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import styles from "./LiveRanking.module.css";

const placeOf = (item: HTMLElement) => item.getBoundingClientRect().top + window.scrollY;

/** A ranked list that animates as it changes: when a cheaper copy is verified it slides into
 * place and the others make room (FLIP), and new entries slide in from the left. While live,
 * each entry shows its place, so a running search reads as a race rather than a silent swap. */
export function LiveRanking({ live, className, label, children }: { live: boolean; className?: string; label?: string; children: ReactNode }) {
    const list = useRef<HTMLOListElement>(null);
    const positions = useRef(new Map<string, number>());
    const order = useRef("");
    const items = Children.toArray(children).filter(isValidElement);
    useLayoutEffect(() => {
        const element = list.current;
        if (!element) return;
        // Only a change of places is a move. A listing that opens or closes pushes the others along, and they follow it as they are.
        const keys = JSON.stringify(items.map(item => item.key)), sameOrder = keys === order.current;
        order.current = keys;
        const still = sameOrder || matchMedia("(prefers-reduced-motion: reduce)").matches;
        const next = new Map<string, number>();
        for (const item of Array.from(element.children) as HTMLElement[]) {
            const key = item.dataset.key!, top = placeOf(item);
            next.set(key, top);
            if (still || typeof item.animate !== "function") continue;
            const before = positions.current.get(key);
            if (before === undefined) {
                if (positions.current.size) item.animate([{ opacity: 0, transform: "translateX(-16px)" }, { opacity: 1, transform: "none" }], { duration: 420, easing: "cubic-bezier(.22, 1, .36, 1)" });
            } else if (Math.abs(before - top) > 1) {
                item.animate([{ transform: `translateY(${before - top}px)` }, { transform: "none" }], { duration: 520, easing: "cubic-bezier(.22, 1, .36, 1)" });
            }
        }
        positions.current = next;
    });
    // Where each entry stands after one of them grew or shrank by itself, so the next real move starts from there.
    useEffect(() => {
        const element = list.current;
        if (!element) return;
        const observer = new ResizeObserver(() => { for (const item of Array.from(element.children) as HTMLElement[]) positions.current.set(item.dataset.key!, placeOf(item)); });
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    return <ol ref={list} className={`${styles.list} ${className ?? ""}`} data-live={live || undefined} aria-label={label}>
        {items.map((item, index) => <li key={item.key} data-key={String(item.key)} className={styles.entry}>
            {live && <span className={styles.place} aria-hidden="true">{index + 1}</span>}
            {item}
        </li>)}
    </ol>;
}
