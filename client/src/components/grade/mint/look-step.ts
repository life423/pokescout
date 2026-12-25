import type { CaptureStep } from "../../../../../shared/scanner/capture-plan.ts";
import type { MintLook } from "../../../../../shared/mint-check.ts";

/** The guided camera for one look. A corner gets its bracket; any other spot or view keeps the whole picture, because only the person knows how to frame it. */
export function lookStep(look: MintLook): CaptureStep {
    const words = { title: look.ask ?? look.place, shortLabel: look.ask ? "new" : look.place.toLowerCase(), tip: look.take, required: false, autoCapture: false } as const;
    if (look.id === "lamp-left" || look.id === "lamp-right") return { ...words, kind: look.id, guide: "card" };
    if (look.frame === "corner" && look.corner) return { ...words, kind: `corner-${look.corner}`, guide: "corner", corner: look.corner };
    return { ...words, kind: "tilt", guide: "corner", unassigned: true };
}
