import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useBack } from "../../back.ts";

export interface PickerOption<T extends string | number> { value: T; label: string }

/**
 * A button that opens a small menu of choices (menuitemradio). Opens on click, Enter, Space or
 * ArrowDown; arrow keys, Home and End move through the choices; Escape or Tab closes it and
 * focus returns to the button. A click outside closes it.
 */
export function Picker<T extends string | number>({ label, value, options, onChange, children, className, menuClassName, align = "start" }: {
    /** What the control sets, for screen readers: "Direction", "Time period", "Minimum price". */
    label: string;
    value: T;
    options: PickerOption<T>[];
    onChange: (value: T) => void;
    /** The button's visible content. */
    children: ReactNode;
    className?: string;
    menuClassName?: string;
    align?: "start" | "end";
}) {
    const [open, setOpen] = useState(false);
    const id = useId();
    const root = useRef<HTMLSpanElement>(null);
    const button = useRef<HTMLButtonElement>(null);
    const items = useRef<(HTMLButtonElement | null)[]>([]);
    const current = Math.max(0, options.findIndex(option => option.value === value));

    useEffect(() => {
        if (!open) return;
        items.current[current]?.focus();
        const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
        document.addEventListener("pointerdown", outside);
        return () => document.removeEventListener("pointerdown", outside);
    }, [open, current]);

    const close = (refocus = true) => { setOpen(false); if (refocus) button.current?.focus(); };
    useBack(open, close);
    const choose = (next: T) => { onChange(next); close(); };
    const move = (from: number, step: number) => items.current[(from + step + options.length) % options.length]?.focus();

    return <span ref={root} className={className} data-open={open || undefined} data-align={align}>
        <button ref={button} type="button" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
            aria-label={`${label}: ${options[current]?.label ?? ""}`}
            onClick={() => setOpen(was => !was)}
            onKeyDown={event => { if (event.key === "ArrowDown" && !open) { event.preventDefault(); setOpen(true); } }}>
            {children}
        </button>
        {open && <span id={id} role="menu" aria-label={label} className={menuClassName}>
            {options.map((option, index) => <button key={String(option.value)} ref={element => { items.current[index] = element; }}
                type="button" role="menuitemradio" aria-checked={option.value === value} tabIndex={-1}
                onClick={() => choose(option.value)}
                onKeyDown={event => {
                    if (event.key === "ArrowDown") { event.preventDefault(); move(index, 1); }
                    else if (event.key === "ArrowUp") { event.preventDefault(); move(index, -1); }
                    else if (event.key === "Home") { event.preventDefault(); items.current[0]?.focus(); }
                    else if (event.key === "End") { event.preventDefault(); items.current[options.length - 1]?.focus(); }
                    else if (event.key === "Escape") { event.preventDefault(); close(); }
                    else if (event.key === "Tab") close(false);
                }}>
                {option.label}
            </button>)}
        </span>}
    </span>;
}
