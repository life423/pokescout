import type { HistoryEntry, HistoryKind } from "../../../../shared/history.ts";
import { PAGE_ICONS } from "../../page-icons.tsx";
import { EmptyPhoto } from "../common/EmptyPhoto.tsx";
import { useStockPhoto } from "../common/StockPhoto.tsx";
import { GradePhoto } from "../collection/GradePhoto.tsx";
import { usePicture } from "../common/SavedPhoto.tsx";
import { ArchivedTag } from "../put-away/usePutAway.tsx";
import { lookups } from "./deals.ts";
import { KINDS, rowText, timeText, type Left } from "./words.ts";
import styles from "./History.module.css";

export function EntryPhoto({ entry, className }: { entry: HistoryEntry; className: string | undefined }) {
    const { find, value } = lookups(entry);
    // A price check already has its card's picture; a search's has to be looked up.
    if (find && value?.imageUrl) return <CardPhoto url={value.imageUrl} className={className} />;
    if (entry.kind === "grade") return <GradePhoto className={className} src={entry.imageUrl} alt="" />;
    return entry.kind === "find" ? <SearchPhoto address={entry.imageUrl} className={className} /> : <CardPhoto url={entry.imageUrl} className={className} />;
}
/** A past Find search's picture is looked up by the server when it's about to be seen. */
function SearchPhoto({ address, className }: { address: string | null; className: string | undefined }) {
    const { url, frame } = usePicture(address);
    return url ? <CardPhoto url={url} className={className} /> : <EmptyPhoto ref={frame} className={className} />;
}
function CardPhoto({ url, className }: { url: string | null; className: string | undefined }) {
    const { src, onError } = useStockPhoto(null, "check-value", [url]);
    return src ? <img className={className} src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={onError} /> : <EmptyPhoto className={className} />;
}
export function KindTag({ kind, long = false }: { kind: HistoryKind; long?: boolean }) {
    return <span className={styles.kind} data-kind={kind}><svg viewBox="0 0 24 24" aria-hidden="true">{PAGE_ICONS[KINDS[kind].icon]}</svg>{long ? KINDS[kind].long : KINDS[kind].short}</span>;
}
/** One line of the list: a card's lookups, or a grade. */
export function EntryRow({ entry, current = false, archived = false, left, onOpen }: { entry: HistoryEntry; /** What a recheck found. */ left?: Left | undefined; current?: boolean; /** Says so, among ones that aren't. */ archived?: boolean; onOpen: () => void }) {
    const { figure, note, line } = rowText(entry, left), kinds = (["find", "value", "flip", "grade"] as const).filter(kind => entry.kind === kind || entry.also?.kind === kind);
    return <button type="button" className={styles.row} data-kind={kinds[0]} data-entry={entry.id} aria-current={current || undefined} onClick={onOpen}>
        <EntryPhoto entry={entry} className={styles.thumb} />
        <span className={styles.what}><span className={styles.tags}>{kinds.map(kind => <KindTag key={kind} kind={kind} />)}{archived && <ArchivedTag />}</span><strong>{entry.name}</strong>{entry.limits && <span>{entry.limits}</span>}<span>{line}</span></span>
        <span className={styles.result} data-covered><strong data-condition={kinds.includes("grade") && !note || undefined}>{figure}</strong>{note && <span>{note}</span>}<time dateTime={entry.at}>{timeText(entry.at)}</time></span>
    </button>;
}
