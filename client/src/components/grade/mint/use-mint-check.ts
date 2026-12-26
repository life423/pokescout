import { useEffect, useRef, useState } from "react";
import { fetchMintLooks, sendMintNote, takeFinalMintLook, type GradePhotos } from "../../../api";
import { dropPhotos, mintSteps, backCorners, offersMintCheck, reopen, startMintCheck, type MintLook, type MintProgress } from "../../../../../shared/mint-check.ts";
import { WHOLE_PHOTO, type CardBox, type PhotoGradeResult } from "../../../../../shared/photo-grade.ts";
import { PHOTO_GRADES_SHOWN } from "../../../../../shared/photo-grades.ts";
import { assessShot } from "../../../../../shared/scanner/quality.ts";
import { lumaOf } from "../../scanner/frames.ts";
import type { CardSide } from "./CardFace.tsx";
import { lookStep } from "./look-step.ts";
import type { OfferFor } from "./MintOffer.tsx";

async function picture(src: string) {
    const image = new Image();
    image.src = src;
    await image.decode();
    return image;
}
/** The card without the table around it. */
async function cutOut(src: string, box: CardBox): Promise<string> {
    const image = await picture(src), canvas = document.createElement("canvas");
    const x = box.x * image.naturalWidth, y = box.y * image.naturalHeight, width = box.width * image.naturalWidth, height = box.height * image.naturalHeight;
    canvas.width = Math.round(width); canvas.height = Math.round(height);
    canvas.getContext("2d")!.drawImage(image, x, y, width, height, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", .9);
}

/** Looks at a new photo on the device, free: what is wrong with it, or null. What the photo shows is for the final look to say. */
async function checkPhoto(look: MintLook, photo: string, others: readonly string[]) {
    if (others.includes(photo)) return { title: "That's a photo you already added", fix: "Take a new one of this spot." };
    const image = await picture(photo).catch(() => null), step = lookStep(look);
    const luma = image && lumaOf(image, { sx: 0, sy: 0, sw: image.naturalWidth, sh: image.naturalHeight });
    if (!luma) return { title: "That photo couldn't be read", fix: "Take it again, or choose another one." };
    const { issues } = assessShot(luma, { kind: step.unassigned ? "front" : step.kind, holder: "none", checkFraming: false });
    if (issues.includes("too-dark")) return { title: "This one is too dark", fix: look.lamp ? "Bring the lamp a little closer." : "Move to brighter light and take it again." };
    if (issues.includes("blurry")) return { title: "This one came out blurry", fix: "Hold the phone a hand's width away and wait for the picture to look sharp." };
    return null;
}

/** One grade's closer look: what was asked, what was added and how it ended. It lives as long as the photos do, so leaving the page loses nothing. */
export function useMintCheck(first: PhotoGradeResult | null, photos: GradePhotos | null, onResult: (result: PhotoGradeResult) => void) {
    const [progress, setProgress] = useState<MintProgress>(startMintCheck), [open, setOpen] = useState(false);
    const [looks, setLooks] = useState<MintLook[] | null>(null), [failed, setFailed] = useState<string | null>(null);
    const [final, setFinal] = useState<PhotoGradeResult | null>(null), [unchanged, setUnchanged] = useState(false);
    const [cards, setCards] = useState<Record<"front" | "back", CardSide> | null>(null);
    const finishing = useRef<Promise<void> | null>(null), work = useRef<AbortController | null>(null), id = first?.id;
    useEffect(() => {
        setProgress(startMintCheck()); setOpen(false); setLooks(null); setFailed(null); setFinal(null); setUnchanged(false); setCards(null);
        const controller = work.current = new AbortController();
        if (photos) {
            const boxes = first?.boxes, side = (name: "front" | "back"): CardSide => ({ src: photos[name], box: WHOLE_PHOTO });
            setCards({ front: side("front"), back: side("back") });
            if (boxes) void Promise.all((["front", "back"] as const).map(async name => [name, { src: await cutOut(photos[name], boxes[name]), box: boxes[name] }] as const))
                .then(cut => { if (!controller.signal.aborted) setCards(Object.fromEntries(cut) as Record<"front" | "back", CardSide>); }, () => {});
        }
        return () => controller.abort();
    }, [id]);

    const all = first?.boxes ? [...backCorners(first.boxes.back), ...looks ?? []] : [];
    const result = final ?? first, ended = !!final || unchanged;
    async function load() {
        if (!first || !photos) return;
        const { signal } = work.current!;
        setFailed(null);
        try { const reply = await fetchMintLooks(first.id, photos, signal); if (!signal.aborted) setLooks(reply.looks); }
        catch (error) { if (!signal.aborted) setFailed(error instanceof Error ? error.message : "Check your connection."); }
    }
    async function takeFinal(sent: MintProgress) {
        const { signal } = work.current!, reply = await takeFinalMintLook(first!.id, photos!, looks ?? [], sent, signal);
        if (signal.aborted) return;
        setFinal(reply); setProgress({ ...dropPhotos(sent, reply.mint?.unclear ?? []), seen: undefined }); setOpen(false); onResult(reply);
    }
    const { steps } = mintSteps(all, progress), left = steps.filter(look => progress.skipped.includes(look.id));
    // Wear found up close settles it: no other photo can lift that card to a 9.
    const settled = !!final?.mint?.findings.some(item => item.wear);
    // Without the numbers a 9 already reads as mint, so nobody is asked for the lamp photos that tell it from a 10.
    const offer: OfferFor | null = !first || !photos || !first.boxes || !offersMintCheck({ ...first, psa: result?.psa ?? null }) ? null
        : !ended ? progress.at > 0 ? "resume" : "start"
        : settled || !left.length || result?.psa === 10 ? null : PHOTO_GRADES_SHOWN && left.every(look => look.lamp) && result?.psa === 9 ? "lamp" : left.every(look => look.lamp) ? null : "skipped";
    return {
        progress, setProgress, open, looks, failed, cards, result, offer, first, load,
        /** Everything was answered and nothing new was added, so there was nothing more to look at. */
        unchanged: unchanged && !final,
        start() { if (ended) setProgress(reopen(all, progress)); setOpen(true); if (!looks) void load(); },
        stop: () => setOpen(false),
        done() { setUnchanged(true); setOpen(false); },
        check: (look: MintLook, photo: string) => checkPhoto(look, photo, [...photos ? [photos.front, photos.back, ...photos.closeUps ?? []] : [], ...Object.entries(progress.photos).filter(([key]) => key !== look.id).map(([, value]) => value)]),
        readNote: async (note: string, about: MintLook | null) => (await sendMintNote(first!.id, photos!, note, about, work.current!.signal)).looks,
        /** Leaving the page and coming back while it runs waits for the same look instead of paying for another. */
        finish: (sent: MintProgress) => finishing.current ??= takeFinal(sent).finally(() => { finishing.current = null; }),
    };
}
