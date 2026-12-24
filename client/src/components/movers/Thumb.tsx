import type { MoverRow } from "../../../../shared/movers/types.ts";
import { isLibraryImage } from "../../../../shared/catalog-photo.ts";
import { moverPhotoPrinting } from "../../../../shared/movers/photo.ts";
import { useStockPhoto } from "../common/StockPhoto.tsx";

/** The card's picture when the snapshot has one, else a plain card-shaped placeholder. */
export function Thumb({ className, row, src: image = row?.imageUrl }: { className: string; row?: MoverRow; src?: string }) {
    const source = image?.startsWith("https://") || isLibraryImage(image) ? image : undefined;
    const reference = isLibraryImage(row?.referencePhotoUrl) ? row?.referencePhotoUrl : undefined;
    const { src, onError } = useStockPhoto(row ? moverPhotoPrinting(row) : null, "movers", [reference, source]);
    if (src) {
        return <span className={className} data-image="true">
            <img key={src} src={src} alt="" loading="lazy" decoding="async" onError={onError} />
        </span>;
    }
    return <span className={className} aria-hidden="true"><span /></span>;
}
