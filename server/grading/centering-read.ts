import sharp from "sharp";
import { type Borders, frameOfPicture, joinViews, measureBorders, type Pixels, type Unread, type View } from "./card-borders.ts";
import { matchPicture } from "./card-match.ts";

// The whole measurement of one photo. It takes about half a second of processor time, so it runs in centering-process.mjs.

/** Longest side read. More pixels than this add time and no accuracy. */
const PHOTO_SIZE = 1600, MARK_SIZE = 1100, PICTURE_MARK_SIZE = 800;
const scale = (by: number): View => [by, 0, 0, 0, by, 0, 0, 0, 1];

async function open(bytes: Uint8Array): Promise<Pixels> {
    const { data, info } = await sharp(bytes, { limitInputPixels: 40_000_000 }).autoOrient().resize(PHOTO_SIZE, PHOTO_SIZE, { fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#fff" }).toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
}
async function gray({ data, width, height }: Pixels, longest: number) {
    const made = await sharp(data, { raw: { width, height, channels: 3 } }).resize(longest, longest, { fit: "inside", withoutEnlargement: true }).greyscale().raw().toBuffer({ resolveWithObject: true });
    return { image: { data: made.data, width: made.info.width, height: made.info.height }, by: width / made.info.width };
}

/** The borders of the card in `photo`, found with a clean picture of the same card, or why they can't be read. */
export async function readCentering(photo: Uint8Array, picture: Uint8Array): Promise<Borders | Unread | "picture" | "no-match"> {
    const clean = await open(picture), frame = frameOfPicture(clean);
    if (!frame) return "picture";
    const seen = await open(photo), [from, to] = await Promise.all([gray(clean, PICTURE_MARK_SIZE), gray(seen, MARK_SIZE)]);
    const view = await matchPicture(from.image, to.image);
    return view ? measureBorders(seen, joinViews(scale(to.by), joinViews(view, joinViews(scale(1 / from.by), frame)))) : "no-match";
}
