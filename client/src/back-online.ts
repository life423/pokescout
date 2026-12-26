import { useEffect, useRef } from "react";

/** Loads a page that failed again once the phone or computer has its connection back. "Try again" stays for every other reason. */
export function useBackOnline(failed: boolean, retry: () => void) {
    const latest = useRef(retry);
    latest.current = retry;
    useEffect(() => {
        if (!failed) return;
        const back = () => latest.current();
        window.addEventListener("online", back);
        return () => window.removeEventListener("online", back);
    }, [failed]);
}
