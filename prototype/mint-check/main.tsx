// A prototype to tap through, on its own: sample photos, no server, no AI and no camera. Not part of the app's build.
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { couldBeMint, startMintCheck, type MintLook, type MintProgress } from "../../shared/mint-check.ts";
import { canScanCards } from "../../client/src/photo-capture.ts";
import { MintCheck } from "../../client/src/components/grade/mint/MintCheck.tsx";
import { MintFindings } from "../../client/src/components/grade/mint/MintFindings.tsx";
import { MintOffer } from "../../client/src/components/grade/mint/MintOffer.tsx";
import { GradeReasons } from "../../client/src/components/grade/PhotoGrader.tsx";
import { NextCard } from "./NextCard.tsx";
import grader from "../../client/src/components/grade/PhotoGrader.module.css";
import { SampleCamera } from "./SampleCamera.tsx";
import { photo, SAMPLES, type Sample } from "./samples.ts";
import "../../client/src/styles/tokens.css";
import "../../client/src/styles/base.css";
import "./prototype.css";

const wait = (ms: number) => new Promise(done => setTimeout(done, ms));

function Card({ sample, offline, onOnline, phone }: { sample: Sample; offline: boolean; onOnline: () => void; phone: boolean }) {
    const [progress, setProgress] = useState(startMintCheck), [open, setOpen] = useState(false);
    const [looks, setLooks] = useState<MintLook[] | null>(null), [failed, setFailed] = useState(false);
    const [final, setFinal] = useState<ReturnType<Sample["finish"]> | null>(null), [nothingNew, setNothingNew] = useState(false);
    const blurred = useRef(false), heading = useRef<HTMLHeadingElement>(null);
    const grade = final?.grade ?? sample.first, offered = couldBeMint({ status: "graded", psa: sample.first.psa }) && !final && !nothingNew;
    async function load() {
        setFailed(false);
        await wait(1100);
        if (offline) { setFailed(true); onOnline(); } else setLooks(sample.looks);
    }
    const start = () => { setOpen(true); if (!looks) void load(); };
    const next = async (look: MintLook) => sample.blurryFirst?.look === look.id && !blurred.current ? sample.blurryFirst.photo : sample.shots[look.id]!;
    const view = (look: MintLook) => sample.blurryFirst?.look === look.id && !blurred.current ? sample.blurryFirst.photo : sample.shots[look.id]!;
    const close = () => { setOpen(false); requestAnimationFrame(() => heading.current?.focus()); };
    return <div className={`${grader.grader} ${grader.wide}`}><div className={grader.result}>
        <div className={grader.hero}>
            <img className={grader.heroPhoto} src={sample.card} alt="Your card" />
            <div className={grader.heroText}>
                <p className={grader.eyebrow}>Grade</p>
                <h2 className={grader.cardName} tabIndex={-1} ref={heading}>{sample.name}</h2>
                <div className={grader.grades}>{([["PSA", grade.psa], ["CGC", grade.cgc]] as const).map(([company, value], index) => <div key={company} className={grader.grade} data-main={index === 0 || undefined}>
                    <span className={grader.company}>{company}</span><span className={grader.gradeValue}>{value}</span></div>)}</div>
                <p className={grader.condition}><strong>{grade.condition}</strong> {grade.conditionName}</p>
            </div>
        </div>
        {offered && <MintOffer started={progress.at > 0} onStart={start} />}
        {final && <MintFindings {...final} />}
        {nothingNew && <MintFindings title="Your grade stays the same" summary={progress.skipped.length ? "Nothing new was added. Take the close-ups any time to check again." : "You saw no flaws, so there was nothing more to photograph."} findings={[]} />}
        <GradeReasons result={grade} />
        <p className={grader.fine}>Not an official PSA or CGC grade.</p>
        <NextCard main={!offered} onAgain={() => { setFinal(null); setNothingNew(false); setProgress(startMintCheck()); setLooks(null); blurred.current = false; scrollTo(0, 0); }} />
    </div>
    {open && <MintCheck looks={looks} failed={failed} onRetry={() => void load()} photos={{ front: sample.front, back: sample.back }} grade={`PSA ${sample.first.psa}`}
        progress={progress} onProgress={setProgress} camera={phone ? add => <SampleCamera key={add.look.id} {...add} view={view(add.look)} /> : undefined}
        choose={next} check={async (look, added) => {
            await wait(700);
            if (added !== photo("raichu-holo-blurry")) return null;
            blurred.current = true;
            return { title: "This one came out blurry", fix: "Hold the phone a hand's width away and wait for the picture to look sharp." };
        }}
        finish={async done => { await wait(2200); if (offline) { onOnline(); throw new Error("offline"); } setFinal(sample.finish(done)); close(); scrollTo(0, 0); }}
        onStop={close} onDone={() => { setNothingNew(true); close(); scrollTo(0, 0); }} />}
    </div>;
}

function Prototype() {
    const [id, setId] = useState(location.hash.slice(1) || SAMPLES[0]!.id), [offline, setOffline] = useState(false), [run, setRun] = useState(0);
    const sample = SAMPLES.find(item => item.id === id) ?? SAMPLES[0]!;
    const phone = canScanCards();
    useEffect(() => { document.body.dataset.sample = sample.id; }, [sample.id]);
    return <>
        <aside className="proto" aria-label="Prototype controls">
            <p><strong>Prototype.</strong> Sample cards and made-up grades. Nothing is sent.</p>
            <div className="proto-cards" role="group" aria-label="Sample card">{SAMPLES.map(item => <button key={item.id} type="button" aria-pressed={item.id === sample.id}
                onClick={() => { setId(item.id); setRun(value => value + 1); scrollTo(0, 0); }}>{item.label}</button>)}</div>
            <label><input type="checkbox" checked={offline} onChange={event => setOffline(event.target.checked)} />Drop the connection once</label>
        </aside>
        <main><Card key={`${sample.id}-${run}`} sample={sample} offline={offline} onOnline={() => setOffline(false)} phone={phone} /></main>
    </>;
}
createRoot(document.getElementById("root")!).render(<Prototype />);
