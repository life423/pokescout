import { useMemo } from "react";
import { GuidedCapture } from "../../scanner/GuidedCapture.tsx";
import { lookStep } from "./look-step.ts";
import type { AddPhoto } from "./MintCheck.tsx";

/** Takes the photo for one look. */
export function LookCamera({ look, onPhoto, onSkip, onBack }: AddPhoto) {
    const steps = useMemo(() => [lookStep(look)], [look]), kind = steps[0]!.kind;
    return <GuidedCapture startAt={kind} steps={steps} onSend={() => {}} onSkip={onSkip} onCancel={shots => { const shot = shots[kind]; if (shot) onPhoto(shot.image.dataUrl); else onBack(); }} />;
}
