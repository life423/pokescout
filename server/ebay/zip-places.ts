import { readFileSync } from "node:fs";
import { Router } from "express";

/** US ZIP codes with their town and a center point, read once from our own copy of the GeoNames list
 * (us-zips.tsv, CC BY 4.0), so no outside service ever sees a ZIP or a location. */
export interface ZipPlace { zip: string; city: string; state: string }
type Row = ZipPlace & { lat: number; lon: number };
let rows: Row[] | undefined;
let byZip: Map<string, Row> | undefined;
function load(): Map<string, Row> {
    if (byZip) return byZip;
    rows = readFileSync(new URL("./us-zips.tsv", import.meta.url), "utf8").split("\n").flatMap(line => {
        if (!line || line.startsWith("#")) return [];
        const [zip, city, state, lat, lon] = line.split("\t");
        return zip && city && state ? [{ zip, city, state, lat: Number(lat), lon: Number(lon) }] : [];
    });
    return byZip = new Map(rows.map(row => [row.zip, row]));
}
const place = ({ zip, city, state }: Row): ZipPlace => ({ zip, city, state });

export function zipPlace(zip: string): ZipPlace | null {
    const row = load().get(zip.slice(0, 5));
    return row ? place(row) : null;
}

/** The ZIP whose center is closest to a point inside the US. */
export function nearestZip(lat: number, lon: number): ZipPlace | null {
    load();
    let best: Row | undefined, bestDistance = Infinity;
    const scale = Math.cos(lat * Math.PI / 180) ** 2;
    for (const row of rows!) {
        const distance = (row.lat - lat) ** 2 + (row.lon - lon) ** 2 * scale;
        if (distance < bestDistance) { best = row; bestDistance = distance; }
    }
    // About 1.5 degrees: farther than that from every ZIP center (even in rural Alaska) is outside the US.
    return best && bestDistance < 2.25 ? place(best) : null;
}

export function zipPlaceRoutes() {
    const api = Router();
    api.get("/:zip", (req, res) => {
        const zip = String(req.params.zip);
        if (!/^\d{5}$/.test(zip)) { res.status(400).json({ error: "Enter a five-digit ZIP code." }); return; }
        const found = zipPlace(zip);
        res.set("Cache-Control", "private, max-age=86400");
        found ? res.json(found) : res.status(404).json({ error: "ZIP not found." });
    });
    // The browser's location is used once to pick a ZIP and is not stored or logged.
    api.post("/nearest", (req, res) => {
        const lat = Number(req.body?.lat), lon = Number(req.body?.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) { res.status(400).json({ error: "Invalid location." }); return; }
        res.set("Cache-Control", "no-store");
        const found = nearestZip(lat, lon);
        found ? res.json(found) : res.status(404).json({ error: "That location is outside the US." });
    });
    return api;
}
