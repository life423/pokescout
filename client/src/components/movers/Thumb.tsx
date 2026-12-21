import { useState } from "react";

/** The card's picture when the snapshot has one, else a plain card-shaped placeholder. */
export function Thumb({ className, src }: { className: string; src?: string }) {
    const [failed, setFailed] = useState(false);
    if (src && !failed && src.startsWith("https://")) {
        return <span className={className} data-image="true">
            <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
        </span>;
    }
    return <span className={className} aria-hidden="true"><span /></span>;
}
