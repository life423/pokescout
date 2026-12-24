import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { usePhone } from "../phone.ts";
import { useDialog } from "../useDialog";
import { Drawer } from "./Drawer";
import styles from "./OpenInPlace.module.css";

// Something that opens inside the page, at the page's own width, and moves what follows down. Nothing is covered or
// dimmed, so the rest of the page stays in use. Its close button, Escape and Android's Back close it, and focus goes
// back to what opened it. On a phone it fills the screen instead, unless `phone` says to stay in the page.
interface Props {
    open: boolean;
    onClose: () => void;
    /** Names it for screen readers, and heads the phone's panel. */
    title: string;
    /** The small line at its top. */
    label: string;
    closeLabel: string;
    /** What to go back to on closing, for an opener that leaves the page while this is open. */
    returnFocus?: RefObject<HTMLElement | null>;
    phone?: "panel" | "in-page";
    className?: string;
    children: ReactNode;
}

export function OpenInPlace({ phone = "panel", ...props }: Props) {
    const isPhone = usePhone();
    if (isPhone && phone === "panel") return <Drawer wide open={props.open} onClose={props.onClose} title={props.title} returnFocus={props.returnFocus}>{props.open && props.children}</Drawer>;
    return props.open ? <InPage {...props} /> : null;
}

function InPage({ onClose, title, label, closeLabel, returnFocus, className = "", children }: Omit<Props, "open" | "phone">) {
    const box = useRef<HTMLElement>(null);
    useDialog(true, box, onClose, { modal: false, returnFocus });
    useEffect(() => {
        const top = box.current!.getBoundingClientRect().top, opener = returnFocus;
        // Opened low on the screen, or above it: bring it into view. Otherwise the page stays where it is.
        if (top < 0 || top > innerHeight / 2) box.current!.scrollIntoView({ block: "start", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
        // Closed from far down, the page would jump to whatever moved up; go back to what opened it.
        return () => opener?.current?.scrollIntoView({ block: "nearest" });
    }, []);
    return <section ref={box} className={`${styles.box} ${className}`} aria-label={title}>
        <div className={styles.head}>
            <p>{label}</p>
            <button type="button" className={styles.close} onClick={onClose}>{closeLabel}<span aria-hidden="true">×</span></button>
        </div>
        {children}
    </section>;
}
