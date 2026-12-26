import { useEffect, useRef } from "react";
import { CloseIcon } from "./icons.tsx";
import styles from "./RemovePhoto.module.css";

/** The small × on a taken photo. Its touch area is a full finger wide; the photo itself stays the way to retake. */
export function RemovePhoto({ name, onRemove }: { name: string; onRemove: () => void }) {
    return <button type="button" className={styles.remove} aria-label={`Remove ${name}`} onClick={onRemove}><span><CloseIcon /></span></button>;
}

/** Says which photo went, with a way to take it back. It stays until the photo is replaced, so there is no rush. */
export function RemovedPhoto({ name, onUndo }: { name: string; onUndo: () => void }) {
    const undo = useRef<HTMLButtonElement>(null);
    // The × that had the focus is gone.
    useEffect(() => undo.current?.focus({ preventScroll: true }), []);
    return <p className={styles.removed} role="status">{name} photo removed<button type="button" ref={undo} onClick={onUndo}>Undo</button></p>;
}
