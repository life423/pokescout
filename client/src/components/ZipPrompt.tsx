import { useEffect, useId, useRef, useState } from "react";
import { persistShippingZip } from "./ShippingDestination";
import styles from "./ZipPrompt.module.css";

/** Asks for the delivery ZIP right where the search is: a popover under Find on a computer, a bottom sheet on a phone.
 * Five digits save it on their own (Enter and Save work too), then it closes and the caller carries on. */
export function ZipPrompt({ current, onSaved, onSkip, onClose }: { current: string | null; onSaved: (zip: string) => void; onSkip?: () => void; onClose: () => void }) {
    const id = useId();
    const input = useRef<HTMLInputElement>(null);
    const [zip, setZip] = useState(current ?? "");
    const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
    useEffect(() => { input.current?.focus(); }, []);
    useEffect(() => {
        const key = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
        document.addEventListener("keydown", key);
        return () => document.removeEventListener("keydown", key);
    }, [onClose]);
    async function save(value: string) {
        if (state === "saving" || state === "saved" || !/^\d{5}$/.test(value)) return;
        if (value === current) { onClose(); return; }
        setState("saving");
        try {
            await persistShippingZip(value);
            setState("saved");
            setTimeout(() => onSaved(value), 450);
        } catch { setState("error"); }
    }
    return <>
        <div className={styles.scrim} onClick={onClose} aria-hidden="true" />
        <div className={styles.prompt} role="dialog" aria-labelledby={`${id}-title`}>
            <p id={`${id}-title`} className={styles.title}>Where should it ship?</p>
            <p className={styles.sub}>So every total includes shipping.</p>
            <div className={styles.row}>
                <input ref={input} id={`${id}-zip`} aria-label="ZIP code" type="text" inputMode="numeric" autoComplete="postal-code" maxLength={5} pattern="\d{5}"
                    placeholder="ZIP code" value={zip} disabled={state === "saving" || state === "saved"} aria-invalid={state === "error" || undefined}
                    onChange={event => { const value = event.target.value.replace(/\D/g, "").slice(0, 5); setZip(value); setState("idle"); if (value.length === 5) void save(value); }}
                    onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); void save(zip); } }} />
                <button type="button" className={styles.save} disabled={zip.length !== 5 || state === "saving" || state === "saved"} onClick={() => void save(zip)}>Save</button>
            </div>
            <p className={styles.status} role="status" data-state={state}>
                {state === "saved" ? `✓ Ships to ${zip}` : state === "error" ? "That didn't save. Try again." : state === "saving" ? "Saving…" : "\u00a0"}
            </p>
            {onSkip && <button type="button" className={styles.skip} onClick={onSkip}>Skip for now</button>}
        </div>
    </>;
}
