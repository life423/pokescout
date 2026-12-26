import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { SavedGrade } from "../../../../shared/collection/saved-grade.ts";
import { request, type PhotoGradeResult } from "../../api";
import { useBackOnline } from "../../back-online.ts";
import { savePutAway } from "../history/load";
import { MyGrades, type GradesPlace } from "./MyGrades";

const base = "/api/my-grades";

export function GradeHistory({ onNew, onOpen, place }: { place: RefObject<GradesPlace>; onNew: () => void; onOpen: (result: PhotoGradeResult, thumbnail: string | null) => void }) {
    const [grades, setGrades] = useState<SavedGrade[]>(place.current.grades ?? []);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(!place.current.grades);
    /** The list itself didn't come in. Never shown as having no grades. */
    const [failed, setFailed] = useState(false), [attempt, setAttempt] = useState(0);
    const opening = useRef<AbortController | null>(null);
    useEffect(() => {
        const controller = new AbortController();
        request<SavedGrade[]>(base, { signal: controller.signal, cache: "no-store" }).then(
            list => { if (!controller.signal.aborted) { setGrades(list); setFailed(false); setLoading(false); } },
            () => { if (!controller.signal.aborted) { setFailed(true); setLoading(false); } });
        return () => controller.abort();
    }, [attempt]);
    useEffect(() => () => opening.current?.abort(), []);
    const retry = () => { setLoading(true); setError(null); setAttempt(n => n + 1); };
    useBackOnline(failed, retry);
    // Kept with the place, so Back shows the list at once while the newest one is read.
    useEffect(() => { if (!loading && !failed) place.current.grades = grades; }, [grades, loading, failed, place]);
    // Back from an opened grade returns to where the list was, once its rows are here.
    useLayoutEffect(() => { if (!loading) window.scrollTo({ top: place.current.top }); }, [loading, place]);
    return <MyGrades place={place} grades={grades} loading={loading} error={error} failed={failed} onRetry={retry} onGradeNew={onNew} onGradeAgain={onNew}
        onPutAway={(ids, put) => {
            const { current } = place;
            if (current.grades) current.grades = put === "deleted" ? current.grades.filter(grade => !ids.includes(grade.id)) : current.grades.map(grade => ids.includes(grade.id) ? ({ ...grade, archived: put ? true : undefined }) : grade);
            return savePutAway(ids, put);
        }}
        onOpen={async row => {
            opening.current?.abort();
            const top = window.scrollY;
            const controller = opening.current = new AbortController();
            try {
                const result = await request<PhotoGradeResult>(base + "/" + row.id, { signal: controller.signal, cache: "no-store" });
                if (controller.signal.aborted) return;
                place.current.top = top;
                setError(null);
                onOpen(result, row.thumbnailUrl);
                window.scrollTo({ top: 0 });
            } catch { if (!controller.signal.aborted) setError("This grade couldn't be opened."); }
        }}
        onRename={async (row, title) => {
            const saved = await request<{ title: string | null }>(base + "/" + row.id, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title }) });
            setGrades(list => list.map(item => item.id === row.id ? { ...item, title: saved.title } : item));
        }} />;
}
