import { capturePlan, type CaptureStep } from "../../../../shared/scanner/capture-plan.ts";

// File imports and the submitted bundle keep their original slot order.
export const GRADE_SLOTS = capturePlan({ holder: "none", holo: true }).map(step => step.kind);

export function gradeWalkthrough(plan: readonly CaptureStep[]) {
    const front = plan.filter(step => step.kind !== "back").map(step => {
        if (step.unassigned) return step;
        if (step.corner) return { ...step, shortLabel: "Front " + step.shortLabel.toLowerCase() };
        if (step.kind === "tilt") return { ...step, title: "Front tilt", shortLabel: "Front tilt" };
        return step;
    });
    return [...front, ...plan.filter(step => step.kind === "back")];
}
