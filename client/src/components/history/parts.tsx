import { useState } from "react";
import type { HistoryEntry, HistoryKind } from "../../../../shared/history.ts";
import { PAGE_ICONS } from "../../page-icons.tsx";
import { EmptyPhoto } from "../common/EmptyPhoto.tsx";
import { useStockPhoto } from "../common/StockPhoto.tsx";
import { GradePhoto } from "../collection/GradePhoto.tsx";
import { useNearScreen } from "../common/useNearScreen.ts";
import { ArchivedTag } from "../put-away/usePutAway.tsx";
import { loadPicture } from "./load.ts";
import { KINDS, rowText, timeText } from "./words.ts";
import styles from "./History.module.css";

export function EntryPhoto({ entry, className }: { entry: HistoryEntry; className: string | undefined }) {
    if (entry.kind === "grade") return <GradePhoto className={className} src={entry.imageUrl} alt="" />;
    return entry.kind === "find" ? <SearchPhoto address={entry.imageUrl} className={className} /> : <CardPhoto url={entry.imageUrl} className={className} />;
}
/** A past Find search's picture is looked up by the server when it's about to be seen. */
function SearchPhoto({ address, className }: { address: string | null; className: string | undefined }) {
    const [found, setFound] = useState<{ address: string; url: string | null } | null>(null);
    const frame = useNearScreen<HTMLSpanElement>(address, (address, signal) => {
        loadPicture(address, signal).then(url => { if (!signal.aborted) setFound({ address, url }); }).catch(() => {});
    });
    return found && found.address === address && found.url ? <CardPhoto url={found.url} className={className} /> : <EmptyPhoto ref={frame} className={className} />;
}
function CardPhoto({ url, className }: { url: string | null; className: string | undefined }) {
    const { src, onError } = useStockPhoto(null, "check-value", [url]);
    return src ? <img className={className} src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={onError} /> : <EmptyPhoto className={className} />;
}
export function KindTag({ kind, long = false }: { kind: HistoryKind; long?: boolean }) {
    return <span className={styles.kind} data-kind={kind}><svg viewBox="0 0 24 24" aria-hidden="true">{PAGE_ICONS[KINDS[kind].icon]}</svg>{long ? KINDS[kind].long : KINDS[kind].short}</span>;
}
/** One past search or grade in a list. */
export function EntryRow({ entry, current = false, archived = false, onOpen }: { entry: HistoryEntry; current?: boolean; /** Says so, among ones that aren't. */ archived?: boolean; onOpen: () => void }) {
    const { figure, note, line } = rowText(entry);
    return <button type="button" className={styles.row} data-kind={entry.kind} data-entry={entry.id} aria-current={current || undefined} onClick={onOpen}>
        <EntryPhoto entry={entry} className={styles.thumb} />
        <span className={styles.what}><span className={styles.tags}><KindTag kind={entry.kind} />{archived && <ArchivedTag />}</span><strong>{entry.name}</strong><span>{line}</span></span>
        <span className={styles.result} data-covered><strong>{figure}</strong><span>{note}</span><time dateTime={entry.at}>{timeText(entry.at)}</time></span>
    </button>;
}
