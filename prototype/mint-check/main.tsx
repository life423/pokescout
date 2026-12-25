// A prototype to tap through, on its own: sample photos, no server, no AI and no camera. Not part of the app's build.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { capGrade, couldBeMint, FIRST_LOOK_TOP, mintTop, reopen, startMintCheck, type MintLook, type MintProgress } from "../../shared/mint-check.ts";
import { canScanCards } from "../../client/src/photo-capture.ts";
import { MintCheck } from "../../client/src/components/grade/mint/MintCheck.tsx";
import { MintOffer, type OfferFor } from "../../client/src/components/grade/mint/MintOffer.tsx";
import { Desk } from "./Desk.tsx";
import { NextCard } from "./NextCard.tsx";
import { SampleCamera } from "./SampleCamera.tsx";
import { photo, readSampleNote, sampleShot, SAMPLES, type Sample } from "./samples.ts";
import "../../client/src/styles/tokens.css";
import "../../client/src/styles/base.css";
import "./prototype.css";

const wait = (ms: number) => new Promise(done => setTimeout(done, ms));

function Card({ sample, offline, onOnline, phone }: { sample: Sample; offline: boolean; onOnline: () => void; phone: boolean }) {
    const [progress, setProgress] = useState(startMintCheck), [open, setOpen] = useState(false);
    const [looks, setLooks] = useState<MintLook[] | null>(null), [failed, setFailed] = useState(false);
    const [final, setFinal] = useState<ReturnType<Sample["finish"]> | null>(null), [nothingNew, setNothingNew] = useState(false);
    const blurred = useRef(false), heading = useRef<HTMLHeadingElement>(null);
    const first = capGrade(sample.first, FIRST_LOOK_TOP), grade = final?.grade ?? first, ended = !!final || nothingNew, unfinished = progress.skipped.length > 0 || progress.seen !== undefined;
    const offer: OfferFor | null = !couldBeMint({ status: "graded", psa: grade.psa }) ? null : !ended ? progress.at > 0 ? "resume" : "start" : !unfinished ? null : grade.psa === 9 ? "lamp" : "skipped";
    async function load() {
        setFailed(false);
        await wait(1100);
        if (offline) { setFailed(true); onOnline(); } else setLooks(sample.looks);
    }
    const start = () => { if (ended && looks) setProgress(reopen(looks, progress)); setOpen(true); if (!looks) void load(); };
    const view = (look: MintLook) => sample.blurryFirst?.look === look.id && !blurred.current ? sample.blurryFirst.photo : sampleShot(sample, look);
    const close = () => { setOpen(false); requestAnimationFrame(() => heading.current?.focus()); };
    const spots = Object.fromEntries((looks ?? []).map(look => [look.place, look]));
    const findings = (final?.findings ?? []).map(item => { const look = spots[item.place]; return look && look.frame !== "card" ? { ...item, side: look.side, at: look.at } : item; });
    const outcome = final ?? (nothingNew ? { title: "Your grade stays the same", summary: progress.skipped.length ? "Nothing new was added." : "There was nothing more to photograph." } : undefined);
    return <>
    <Desk name={sample.name} cards={sample.cards} grade={grade} art={sample.card} mint={!!final && final.grade.psa === 10} findings={findings} title={outcome?.title} summary={outcome?.summary} heading={heading}
        offer={offer && <MintOffer now={offer} onStart={start} />}
        actions={<NextCard main={!offer} onAgain={() => { setFinal(null); setNothingNew(false); setProgress(startMintCheck()); setLooks(null); blurred.current = false; scrollTo(0, 0); }} />} />
    {open && <MintCheck looks={looks} failed={failed} onRetry={() => void load()} photos={{ front: sample.front, back: sample.back }} cards={sample.cards} grade={`PSA ${first.psa}`}
        progress={progress} onProgress={setProgress} camera={phone ? add => <SampleCamera key={add.look.id} {...add} view={view(add.look)} /> : undefined}
        choose={async look => view(look)} check={async (look, added) => {
            await wait(700);
            if (added !== photo("raichu-holo-blurry")) return null;
            blurred.current = true;
            return { title: "This one came out blurry", fix: "Hold the phone a hand's width away and wait for the picture to look sharp." };
        }}
        readNote={async (text, about) => { await wait(1500); if (offline) { onOnline(); throw new Error("offline"); } return readSampleNote(sample, text, about); }}
        finish={async done => { await wait(2200); if (offline) { onOnline(); throw new Error("offline"); } const result = sample.finish(done); setFinal({ ...result, grade: capGrade(result.grade, mintTop(sample.looks, done)) }); setProgress({ ...done, seen: undefined }); close(); scrollTo(0, 0); }}
        onStop={close} onDone={() => { setNothingNew(true); close(); scrollTo(0, 0); }} />}
    </>;
}

function Prototype() {
    const [id, setId] = useState(location.hash.slice(1) || SAMPLES[0]!.id), [offline, setOffline] = useState(false), [run, setRun] = useState(0);
    const sample = SAMPLES.find(item => item.id === id) ?? SAMPLES[0]!;
    const phone = canScanCards();
    useEffect(() => { document.body.dataset.sample = sample.id; }, [sample.id]);
    return <>
        <aside className="proto" aria-label="Prototype controls">
            <p><strong>Prototype.</strong> Sample cards, made-up grades and written replies. Nothing is sent.</p>
            <div className="proto-cards" role="group" aria-label="Sample card">{SAMPLES.map(item => <button key={item.id} type="button" aria-pressed={item.id === sample.id}
                onClick={() => { setId(item.id); setRun(value => value + 1); scrollTo(0, 0); }}>{item.label}</button>)}</div>
            <label><input type="checkbox" checked={offline} onChange={event => setOffline(event.target.checked)} />Drop the connection once</label>
        </aside>
        <main><Card key={`${sample.id}-${run}`} sample={sample} offline={offline} onOnline={() => setOffline(false)} phone={phone} /></main>
    </>;
}
createRoot(document.getElementById("root")!).render(<Prototype />);
