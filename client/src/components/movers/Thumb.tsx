import type { MoverRow } from "../../../../shared/movers/types.ts";
import { isAppImage, isLibraryImage } from "../../../../shared/catalog-photo.ts";
import { moverPhotoPrinting } from "../../../../shared/movers/photo.ts";
import { smallScan } from "../../../../shared/backup-scan.ts";
import { useStockPhoto } from "../common/StockPhoto.tsx";

/** The card's picture when the snapshot has one, else a plain card-shaped placeholder. A list asks for the small file first,
 * so its pictures fill in sooner; `large` is for the open card. */
export function Thumb({ className, row, src: image = row?.imageUrl, large = false }: { className: string; row?: MoverRow; src?: string; large?: boolean }) {
    const source = image?.startsWith("https://") || isLibraryImage(image) ? image : undefined;
    const reference = isAppImage(row?.referencePhotoUrl) ? row?.referencePhotoUrl : undefined;
    const { src, onError } = useStockPhoto(row ? moverPhotoPrinting(row) : null, "movers", [reference, source && !large ? smallScan(source) : null, source]);
    if (src) {
        return <span className={className} data-image="true">
            <img key={src} src={src} alt="" loading="lazy" decoding="async" onError={onError} />
        </span>;
    }
    return <span className={className} aria-hidden="true"><span /></span>;
}
