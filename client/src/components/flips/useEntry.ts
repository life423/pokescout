import { useState } from "react";

/** The words in a box that holds a number. A good value counts as it's typed. A bad one puts back the value from before the typing,
 * so the "52" on the way to "520" never counts, and the box keeps what was typed until it's corrected. */
export function useEntry(value: number, parse: (text: string) => number | null, onPick: (value: number) => void) {
    const [typed, setTyped] = useState<{ text: string; before: number } | null>(null);
    return {
        text: typed?.text ?? null,
        bad: typed !== null && typed.text !== "" && parse(typed.text) === null,
        type(text: string) {
            const before = typed?.before ?? value, next = parse(text) ?? before;
            setTyped({ text, before });
            if (next !== value) onPick(next);
        },
        /** Leaving the box: good and empty ones show the value that counts again. */
        leave() { if (typed && (typed.text === "" || parse(typed.text) !== null)) setTyped(null); },
        clear() { setTyped(null); },
    };
}
