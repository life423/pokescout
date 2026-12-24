import { useEffect, useState, type ImgHTMLAttributes, type ReactNode } from "react";
import { photoGapBatchSize, type PhotoGap, type PhotoPrinting, type PhotoSurface } from "../../../../shared/catalog-photo-gap.ts";
import { request } from "../../api";

const recent = new Map<string, number>();
const pending = new Set<string>();
let scheduled = false;
function flush() {
    scheduled = false;
    const reports = [...pending];
    pending.clear();
    for (let i = 0; i < reports.length; i += photoGapBatchSize) {
        const batch = reports.slice(i, i + photoGapBatchSize);
        const body = "[" + batch.join(",") + "]";
        void request("/api/catalog/photo-gaps", { method: "POST", headers: { "Content-Type": "application/json" }, body })
            .catch(() => { for (const entry of batch) recent.delete(entry); });
    }
}
/** Tell the server a version has no true picture here, at most once in five minutes. */
export const reportPhotoGap = (gap: PhotoGap) => report(JSON.stringify(gap));
function report(body: string) {
    const now = Date.now();
    if ((recent.get(body) ?? 0) > now) return;
    if (recent.size >= 512) recent.delete(recent.keys().next().value!);
    recent.set(body, now + 5 * 60_000);
    pending.add(body);
    if (!scheduled) {
        scheduled = true;
        queueMicrotask(flush);
    }
}

/** Only an exhausted list is a display gap. Old events must not advance the
 * next printing, or skip a backup that successfully loads. */
export function useStockPhoto(printing: PhotoPrinting | null, where: PhotoSurface, candidates: readonly (string | null | undefined)[]) {
    const sources = [...new Set(candidates.filter((s): s is string => Boolean(s)))];
    const key = JSON.stringify([printing, sources]);
    const [state, setState] = useState({ key, index: 0 });
    const index = state.key === key ? state.index : 0;
    if (state.key !== key) setState({ key, index: 0 });
    const src = sources[index];
    const body = src || !printing ? null : JSON.stringify({ printing, where, reason: sources.length ? "load-failed" : "no-source" } satisfies PhotoGap);
    useEffect(() => { if (body) report(body); }, [body]);
    return { src, onError: () => setState(last => last.key === key && last.index === index ? { key, index: index + 1 } : last) };
}

type Props = Omit<ImgHTMLAttributes<HTMLImageElement>, "src" | "onError"> & {
    printing: PhotoPrinting; where: PhotoSurface; sources: readonly (string | null | undefined)[];
    fallback?: ReactNode; wrapperClass?: string;
};
export function StockPhoto({ printing, where, sources, fallback = null, wrapperClass, ...attrs }: Props) {
    const { src, onError } = useStockPhoto(printing, where, sources);
    if (!src) return <>{fallback}</>;
    const img = <img {...attrs} key={src} src={src} onError={onError} />;
    return wrapperClass ? <span className={wrapperClass} aria-hidden="true">{img}</span> : img;
}
