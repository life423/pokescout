// The guided camera's steps. What the card is in (bare, sleeve, hard holder or a graded slab)
// and whether it is holo decide which photos are asked for, in what order, and which framing
// guide each one shows. Pure data: the client walks it and the server can rebuild it to check
// that a bundle holds what its plan promised.

export const HOLDERS = ["none", "penny-sleeve", "top-loader", "magnetic-case", "slab"] as const;
export type Holder = typeof HOLDERS[number];

export const CORNERS = ["top-left", "top-right", "bottom-left", "bottom-right"] as const;
export type Corner = typeof CORNERS[number];

export const SHOT_KINDS = [
    "front", "back",
    "corner-top-left", "corner-top-right", "corner-bottom-left", "corner-bottom-right",
    "tilt",
    "slab-label", "slab-front", "slab-back",
    "lamp-left", "lamp-right",
    "back-corner-top-left", "back-corner-top-right", "back-corner-bottom-left", "back-corner-bottom-right",
] as const;
export type ShotKind = typeof SHOT_KINDS[number];
/** The front again, twice, with one lamp low at the side. Asked for only before a 10, never in the normal guide. */
export const LAMP_KINDS = ["lamp-left", "lamp-right"] as const satisfies readonly ShotKind[];
export const isLamp = (kind: string) => (LAMP_KINDS as readonly string[]).includes(kind);

/** The back's four corners through a clear holder. Asked for only when a holder hides wear in the full photos. */
export const BACK_CORNER_KINDS = CORNERS.map(corner => `back-corner-${corner}` as const);
export const isBackCorner = (kind: string) => (BACK_CORNER_KINDS as readonly string[]).includes(kind);

/** Which guide the viewfinder draws: the whole card, one corner's bracket, a slab's label box, or the whole slab. */
export type FrameGuide = "card" | "corner" | "label" | "slab";

export interface CaptureStep {
    kind: ShotKind;
    /** A bulk upload uses this slot without identifying the region. */
    unassigned?: boolean;
    /** Shown at the top of the viewfinder, e.g. "Top left corner". */
    title: string;
    /** For the review grid under each thumbnail. */
    shortLabel: string;
    /** One line under the viewfinder. */
    tip: string;
    guide: FrameGuide;
    corner?: Corner;
    /** A grade needs the front and the back (Andrew, 2026-12-21); a slab needs its label. Everything else can be skipped. */
    required: boolean;
    /** Takes itself once the on-phone checks pass. Off for close-ups and tilts, where the person decides the moment. */
    autoCapture: boolean;
}

export interface PlanOptions { holder: Holder; holo: boolean }

const CORNER_NAMES: Record<Corner, string> = { "top-left": "Top left", "top-right": "Top right", "bottom-left": "Bottom left", "bottom-right": "Bottom right" };

/** True when the card sits behind rigid plastic, where corners and edges can't be judged closely. */
export const isHardHolder = (holder: Holder) => holder === "top-loader" || holder === "magnetic-case";
export const throughHolder = (holder: Holder) => holder !== "none";

export function capturePlan({ holder, holo }: PlanOptions): CaptureStep[] {
    if (holder === "slab") return [
        { kind: "slab-label", title: "Slab label", shortLabel: "Label", tip: "Fit the label in the box, sharp enough to read the cert number.", guide: "label", required: true, autoCapture: true },
        { kind: "slab-front", title: "Front of the slab", shortLabel: "Front", tip: "Fit the whole slab in the guide. Tilt the phone a little to move glare off the plastic.", guide: "slab", required: false, autoCapture: true },
        { kind: "slab-back", title: "Back of the slab", shortLabel: "Back", tip: "Turn the slab over and fit it in the guide.", guide: "slab", required: false, autoCapture: true },
    ];
    const plastic = holder !== "none";
    const steps: CaptureStep[] = [
        { kind: "front", title: "Front", shortLabel: "Front", tip: plastic ? "Line the guide up with the card, not the holder." : "Lay the card flat and fill the guide.", guide: "card", required: true, autoCapture: true },
        { kind: "back", title: "Back", shortLabel: "Back", tip: "Turn the card over and fill the guide.", guide: "card", required: true, autoCapture: true },
    ];
    // Through a top loader or magnetic case the plastic edge hides the corners and throws its own glare,
    // so close-ups and the tilt would mislead more than they help.
    if (isHardHolder(holder)) return steps;
    for (const corner of CORNERS) steps.push({
        kind: `corner-${corner}`, title: `Front ${CORNER_NAMES[corner].toLowerCase()} corner`, shortLabel: CORNER_NAMES[corner],
        tip: "Face up. Fit this corner in the bracket, then tap the shutter.", guide: "corner", corner, required: false, autoCapture: false,
    });
    if (holo) steps.push({ kind: "tilt", title: "Tilt", shortLabel: "Tilt", tip: "Tilt the card slowly toward a light until the shine crosses the picture.", guide: "card", required: false, autoCapture: false });
    return steps;
}

/** The two photos that can earn a 10. Neither takes itself: the lamp has to be in place first. */
export const LAMP_PLAN: readonly CaptureStep[] = [
    { kind: "lamp-left", title: "Lamp on the left", shortLabel: "Left lamp", tip: "Put one lamp low on the left and turn off other lights. Hold the phone straight above the card.", guide: "card", required: false, autoCapture: false },
    { kind: "lamp-right", title: "Lamp on the right", shortLabel: "Right lamp", tip: "Keep the card where it is and move the lamp to the right.", guide: "card", required: false, autoCapture: false },
];

/** The four close-ups for a card that stays in its holder. The person decides the moment, as with every close-up. */
export const BACK_CORNER_PLAN: readonly CaptureStep[] = CORNERS.map(corner => ({
    kind: `back-corner-${corner}`, title: `Back, ${CORNER_NAMES[corner].toLowerCase()}`, shortLabel: `back ${CORNER_NAMES[corner].toLowerCase()}`,
    tip: "Get close. Fit this corner and the edges beside it. If the plastic shines, tilt the phone a little.", guide: "corner", corner, required: false, autoCapture: false,
}));

/** The first step with no photo and not skipped, or null when every step is settled. */
export function nextStep(plan: readonly CaptureStep[], taken: ReadonlySet<ShotKind>, skipped: ReadonlySet<ShotKind>): CaptureStep | null {
    return plan.find(step => !taken.has(step.kind) && !skipped.has(step.kind)) ?? null;
}

/** Every required photo is in. Optional ones may be missing or skipped. */
export function canFinish(plan: readonly CaptureStep[], taken: ReadonlySet<ShotKind>): boolean {
    return plan.every(step => !step.required || taken.has(step.kind));
}

/** "About a minute" style copy for the setup screen: roughly eight seconds a photo, rounded. */
export function durationText(stepCount: number): string {
    const seconds = stepCount * 8;
    return seconds <= 30 ? "under 30 seconds" : seconds <= 75 ? "about a minute" : `about ${Math.round(seconds / 60)} minutes`;
}
