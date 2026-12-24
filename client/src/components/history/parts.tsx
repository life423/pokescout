import type { HistoryEntry, HistoryKind } from "../../../../shared/history.ts";
import { PAGE_ICONS } from "../../page-icons.tsx";
import { EmptyPhoto } from "../common/EmptyPhoto.tsx";
import { useStockPhoto } from "../common/StockPhoto.tsx";
import { GradePhoto } from "../collection/GradePhoto.tsx";
import { KINDS } from "./words.ts";
import styles from "./History.module.css";

export function EntryPhoto({ entry, className }: { entry: HistoryEntry; className: string | undefined }) {
    const { src, onError } = useStockPhoto(null, "check-value", [entry.imageUrl]);
    if (entry.kind === "grade") return <GradePhoto className={className} src={entry.imageUrl} alt="" />;
    return src ? <img className={className} src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={onError} /> : <EmptyPhoto className={className} />;
}
export function KindTag({ kind, long = false }: { kind: HistoryKind; long?: boolean }) {
    return <span className={styles.kind} data-kind={kind}><svg viewBox="0 0 24 24" aria-hidden="true">{PAGE_ICONS[KINDS[kind].icon]}</svg>{long ? KINDS[kind].long : KINDS[kind].short}</span>;
}
