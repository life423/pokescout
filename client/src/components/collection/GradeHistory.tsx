import { useEffect, useRef, useState } from "react";
import type { SavedGrade } from "../../../../shared/collection/saved-grade.ts";
import { request, type PhotoGradeResult } from "../../api";
import { MyGrades } from "./MyGrades";

const base = "/api/my-grades";

export function GradeHistory({ onNew, onOpen }: { onNew: () => void; onOpen: (result: PhotoGradeResult, thumbnail: string | null) => void }) {
    const [grades, setGrades] = useState<SavedGrade[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const opening = useRef<AbortController | null>(null);
    useEffect(() => {
        const controller = new AbortController();
        request<SavedGrade[]>(base, { signal: controller.signal, cache: "no-store" }).then(setGrades,
            reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Your grades couldn't be loaded. Please reopen My grades."); }).finally(() => setLoading(false));
        return () => { controller.abort(); opening.current?.abort(); };
    }, []);
    return <MyGrades grades={grades} loading={loading} error={error} onGradeNew={onNew} onGradeAgain={onNew}
        onOpen={async row => {
            opening.current?.abort();
            const controller = opening.current = new AbortController();
            try {
                const result = await request<PhotoGradeResult>(base + "/" + row.id, { signal: controller.signal, cache: "no-store" });
                if (!controller.signal.aborted) onOpen(result, row.thumbnailUrl);
            } catch { if (!controller.signal.aborted) setError("This grade couldn't be opened."); }
        }}
        onRename={async (row, title) => {
            const saved = await request<{ title: string | null }>(base + "/" + row.id, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ title }) });
            setGrades(list => list.map(item => item.id === row.id ? { ...item, title: saved.title } : item));
        }} />;
}
