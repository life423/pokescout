// A stand-in Grade page for browser checks, wired the way PhotoGrader would wire it: the guide and
// notes, the guided camera opened at a step, a sample result with answered notes, and My grades.
// window.__graded holds what "Grade my card" would send; window.__events logs the callbacks.
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { GUIDE_STEPS } from "../../client/src/components/scanner/PhotoGuide.tsx";
import { GradeSetup } from "../../client/src/components/scanner/GradeSetup.tsx";
import { NotesAnswered, GradeResultActions } from "../../client/src/components/scanner/NotesAnswered.tsx";
import { GuidedCapture } from "../../client/src/components/scanner/GuidedCapture.tsx";
import { MyGrades } from "../../client/src/components/collection/MyGrades.tsx";
import "../../client/src/styles/tokens.css";
import "../../client/src/styles/base.css";

const h = React.createElement;
const log = event => { (window.__events ??= []).push(event); };
const SAMPLE = [
    ["Blastoise", "2/102", "Base Set", 7, 7.5, "LP", "2026-12-21T15:00:00Z"],
    ["Dark Charizard", "4/82", "Team Rocket", 8, 8.5, "NM", "2026-12-20T15:00:00Z"],
    ["Ninetales", "12/102", "Base Set", 5, 5.5, "MP", "2026-12-18T15:00:00Z"],
    ["Dark Golbat", "7/82", "Team Rocket", 9, 9, "NM", "2026-12-15T15:00:00Z"],
    ["Gyarados", "6/102", "Base Set", 6, 6.5, "LP", "2026-12-11T15:00:00Z"],
].map(([name, number, set, psa, cgc, condition, gradedAt], index) => ({ id: `g${index}`, gradedAt, title: null, card: { name, number, set }, psa, cgc, condition, thumbnailUrl: null, notes: null, answers: [] }));
const ANSWERS = [
    { kind: "concern", said: "There's more scratching on the holo than the photos show.", answer: "Counted. Surface is graded moderate wear, not minor, so the PSA estimate is 7 instead of 8.", changedGrade: true },
    { kind: "question", said: "Is the mark on the top left corner whitening or dirt?", answer: "Whitening. It shows the same in the corner photo and the tilt photo, so it counts against the corners.", changedGrade: false },
];

function Page({ camera, start, empty }) {
    const [view, setView] = useState(start);
    const [shots, setShots] = useState([]), [notes, setNotes] = useState(""), [capture, setCapture] = useState(null);
    const [grades, setGrades] = useState(empty ? [] : SAMPLE);
    const myGrades = h("button", { type: "button", className: "harness-pill", onClick: () => setView("mine") }, "My grades");
    const photos = Object.fromEntries(shots.map(shot => [shot.kind, shot.image.dataUrl]));
    if (capture) return h(GuidedCapture, { holder: "none", holo: true, startAt: capture, shots, onCancel: () => setCapture(null), onSend: bundle => {
        setShots(bundle.shots); setCapture(null); log({ bundle: bundle.shots.length });
    } });
    if (view === "result") return h("div", { style: { display: "grid", gap: 16 } },
        h("h1", null, "Blastoise · 2/102 · Base Set"), h("p", null, "PSA 7 · CGC 7.5 · Lightly Played (the existing result sits here)"),
        h(NotesAnswered, { answers: ANSWERS }),
        h(GradeResultActions, { onAgain: () => { setShots([]); setNotes(""); setView("setup"); log("again"); }, onMyGrades: () => setView("mine") }));
    if (view === "mine") return h(MyGrades, { grades, onGradeNew: () => setView("setup"), onOpen: grade => log({ open: grade.id }),
        onGradeAgain: grade => { log({ again: grade.id }); setView("setup"); },
        onRename: (grade, title) => setGrades(list => list.map(item => item.id === grade.id ? { ...item, title } : item)),
        onDelete: ids => setGrades(list => list.filter(item => !ids.includes(item.id))) });
    return h(GradeSetup, { photos, camera, notes, onNotes: setNotes, myGrades,
        onStep: kind => { log({ step: kind }); if (camera) setCapture(kind); }, onStart: () => { log("start"); if (camera) setCapture(GUIDE_STEPS.find(kind => !photos[kind]) ?? "front"); },
        onUpload: () => log("upload"), onFiles: files => log({ files: files.length }),
        onGrade: () => { window.__graded = { photos: Object.keys(photos), notes: notes.trim() || null }; setView("result"); } });
}

export function mount(props) { createRoot(document.getElementById("root")).render(h(Page, props)); }
