// The guided camera's state, as a pure reducer: choose what the card is in, walk the steps,
// retake or skip any of them, review, then build the bundle. The React screens only render
// this state and dispatch actions, so every rule here is covered by plain unit tests.

import { canFinish, capturePlan, nextStep, throughHolder, type CaptureStep, type Holder, type ShotKind } from "./capture-plan.ts";
import { CAPTURE_BUNDLE_VERSION, MAX_NOTES_LENGTH, isPlausibleCertNumber, normalizeCertNumber, type CaptureBundle, type CapturedShot, type Grader } from "./capture-bundle.ts";
import { CHECK_VERSION } from "./quality.ts";

export type Screen = "setup" | "shoot" | "review";

export interface CaptureState {
    screen: Screen;
    holder: Holder;
    holo: boolean;
    plan: CaptureStep[];
    /** The step the viewfinder shows; null on setup and review. */
    current: ShotKind | null;
    shots: Partial<Record<ShotKind, CapturedShot>>;
    skipped: ShotKind[];
    /** The photo taken away last, kept so it can be put back. */
    removed?: CapturedShot;
    /** True once the person has been to review, so a retake goes back there instead of on to the next step. */
    reviewed: boolean;
    /** The Grade page offers the optional angles at review. */
    reviewAfterFaces?: boolean;
    certText: string;
    notesText: string;
    grader: Grader | null;
    startedAt: string | null;
}

export type CaptureAction =
    | { type: "choose"; holder?: Holder; holo?: boolean }
    | { type: "start"; at: string }
    | { type: "take"; shot: CapturedShot }
    | { type: "skip" }
    /** "Done": the steps are a guide, so once the required photos are in, go straight to review. */
    | { type: "finish" }
    | { type: "retake"; kind: ShotKind }
    | { type: "remove"; kind: ShotKind }
    /** Undo: puts the last removed photo back, unless a new one took its place. */
    | { type: "restore" }
    | { type: "back" }
    | { type: "cert"; text: string }
    | { type: "notes"; text: string }
    | { type: "grader"; grader: Grader | null };

export function initialCapture(holder: Holder = "none", holo = false): CaptureState {
    return { screen: "setup", holder, holo, plan: capturePlan({ holder, holo }), current: null, shots: {}, skipped: [], reviewed: false, certText: "", notesText: "", grader: null, startedAt: null };
}

/**
 * Opens the camera straight at one step, keeping photos already taken (from the Grade page's photo
 * guide, where each step is a button). After that photo it carries on to the next open step.
 */
export function resumeCapture(options: { holder?: Holder; holo?: boolean; startAt: ShotKind; shots?: readonly CapturedShot[]; at: string; reviewAfterFaces?: boolean; replace?: CapturedShot;
    /** Walk these steps instead of the holder's own (the lamp photos before a 10). */
    steps?: readonly CaptureStep[] }): CaptureState {
    const initial = initialCapture(options.holder, options.holo), base = options.steps ? { ...initial, plan: [...options.steps] } : initial;
    const shots = Object.fromEntries((options.shots ?? []).filter(shot => base.plan.some(step => step.kind === shot.kind)).map(shot => [shot.kind, shot])) as CaptureState["shots"];
    const startAt = base.plan.some(step => step.kind === options.startAt) ? options.startAt : base.plan[0]!.kind;
    const plan = base.plan.map((step, index) => {
        const rejected = options.replace?.kind === step.kind ? options.replace : undefined;
        if (rejected && shots[step.kind]?.image.dataUrl === rejected.image.dataUrl) delete shots[step.kind];
        const required = !!rejected || step.required;
        if (shots[step.kind]?.unassigned || rejected?.unassigned) {
            const title = "Close-up " + (index - 1);
            // The corner crop keeps the whole visible frame. Do not apply
            // a hidden card-shaped crop to a generic view in the tilt slot.
            return { ...step, title, shortLabel: title, guide: "corner" as const, unassigned: true, required, autoCapture: false,
                tip: "Show the same detail clearly and tap the shutter." };
        }
        return rejected ? { ...step, required, autoCapture: false } : step;
    });
    return { ...base, plan, screen: "shoot", current: startAt, shots, startedAt: options.at,
        reviewed: !!shots[startAt] || options.replace?.kind === startAt, reviewAfterFaces: options.reviewAfterFaces };
}

/** Compare the encoded image bytes, ignoring the data URL's media type. */
export function repeatsOtherFace(shots: CaptureState["shots"], kind: ShotKind, url: string) {
    const other = (kind === "front" ? shots.back : kind === "back" ? shots.front : undefined)?.image.dataUrl;
    return !!other && url.slice(url.indexOf(",") + 1) === other.slice(other.indexOf(",") + 1);
}

const taken = (state: CaptureState) => new Set(Object.keys(state.shots) as ShotKind[]);

/** After a photo or a skip: on to the next open step, or to review when none is left (or when this was a retake). */
function advance(state: CaptureState): CaptureState {
    const review = state.reviewed || (state.reviewAfterFaces && state.shots.front && state.shots.back);
    const next = review ? null : nextStep(state.plan, taken(state), new Set(state.skipped));
    return next ? { ...state, screen: "shoot", current: next.kind } : { ...state, screen: "review", current: null, reviewed: true };
}

export function captureReducer(state: CaptureState, action: CaptureAction): CaptureState {
    switch (action.type) {
        case "choose": {
            if (state.screen !== "setup") return state;
            const holder = action.holder ?? state.holder, holo = action.holo ?? state.holo;
            return { ...state, holder, holo, plan: capturePlan({ holder, holo }) };
        }
        case "start":
            if (state.screen !== "setup") return state;
            return advance({ ...state, startedAt: action.at, shots: {}, skipped: [], reviewed: false });
        case "take": {
            if (state.screen !== "shoot" || action.shot.kind !== state.current) return state;
            if (repeatsOtherFace(state.shots, action.shot.kind, action.shot.image.dataUrl)) return state;
            const previous = state.shots[action.shot.kind];
            const shot = { ...action.shot, retakes: previous ? previous.retakes + 1 : action.shot.retakes };
            return advance({ ...state, removed: state.removed?.kind === shot.kind ? undefined : state.removed, shots: { ...state.shots, [shot.kind]: shot }, skipped: state.skipped.filter(kind => kind !== shot.kind) });
        }
        case "skip": {
            const step = state.plan.find(item => item.kind === state.current);
            // A required photo can't be skipped: without the front (or a slab's label) there is nothing to identify.
            if (state.screen !== "shoot" || !step || step.required) return state;
            if (state.shots[step.kind]) return advance(state);
            return advance({ ...state, skipped: state.skipped.includes(step.kind) ? state.skipped : [...state.skipped, step.kind] });
        }
        case "finish":
            if (state.screen !== "shoot" || !canFinish(state.plan, taken(state))) return state;
            return { ...state, screen: "review", current: null, reviewed: true };
        case "retake":
            if (state.screen !== "review" || !state.plan.some(step => step.kind === action.kind)) return state;
            return { ...state, screen: "shoot", current: action.kind };
        case "remove": {
            const removed = state.shots[action.kind];
            if (state.screen !== "review" || !removed) return state;
            const { [action.kind]: _, ...shots } = state.shots;
            return { ...state, shots, removed };
        }
        case "restore":
            if (state.screen !== "review" || !state.removed || state.shots[state.removed.kind]) return state;
            return { ...state, shots: { ...state.shots, [state.removed.kind]: state.removed }, removed: undefined };
        case "back":
            // Never throws photos away: with any taken, back goes to review (to send or retake); with none, to setup.
            if (state.screen === "shoot") return state.reviewed || Object.keys(state.shots).length
                ? { ...state, screen: "review", current: null, reviewed: true } : { ...initialCapture(state.holder, state.holo) };
            return state;
        case "cert": return { ...state, certText: action.text.slice(0, 24) };
        case "notes": return { ...state, notesText: action.text.slice(0, MAX_NOTES_LENGTH) };
        case "grader": return { ...state, grader: action.grader };
    }
}

export const stepIndex = (state: CaptureState) => state.plan.findIndex(step => step.kind === state.current);
/** Whether the viewfinder may offer "Done": every required photo is already in. */
export const canFinishEarly = (state: CaptureState) => state.screen === "shoot" && taken(state).size > 0 && canFinish(state.plan, taken(state));
export const readyToSend = (state: CaptureState) => state.screen === "review" && canFinish(state.plan, taken(state)) &&
    !(state.shots.front && repeatsOtherFace(state.shots, "front", state.shots.front.image.dataUrl));

export function buildBundle(state: CaptureState, details: { id: string; at: string; platform: CaptureBundle["client"]["platform"] }): CaptureBundle {
    const shots = state.plan.map(step => state.shots[step.kind]).filter((shot): shot is CapturedShot => !!shot);
    const sources = new Set(shots.map(shot => shot.source === "file" ? "file" : "live"));
    return {
        version: CAPTURE_BUNDLE_VERSION, id: details.id, startedAt: state.startedAt ?? details.at, finishedAt: details.at,
        holder: state.holder, holo: state.holo, throughHolder: throughHolder(state.holder),
        plan: state.plan.map(step => step.kind), shots, // Steps never reached (the person tapped Done early) count as skipped: the guide is a recommendation.
        skipped: state.plan.map(step => step.kind).filter(kind => !state.shots[kind]),
        slab: state.holder === "slab" ? { certNumber: certToSend(state.certText), grader: state.grader } : null,
        notes: state.notesText.trim() || null,
        client: { platform: details.platform, camera: sources.size > 1 ? "mixed" : sources.has("file") ? "file" : "live", checkVersion: CHECK_VERSION },
    };
}

/** A typo'd cert number never blocks sending: the server reads the label photo instead. */
export function certToSend(text: string): string | null {
    const digits = normalizeCertNumber(text);
    return digits && isPlausibleCertNumber(digits) ? digits : null;
}
