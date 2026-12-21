import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { nearestZip, zipPlace, zipPlaceRoutes } from "../../server/ebay/zip-places.ts";

test("ZIP lookups name the town and pick the nearest ZIP from our own list", async () => {
    assert.deepEqual(zipPlace("76133"), { zip: "76133", city: "Fort Worth", state: "TX" });
    assert.equal(zipPlace("00000"), null);
    assert.equal(nearestZip(32.653, -97.376)?.zip, "76133");
    assert.equal(nearestZip(48.85, 2.35), null, "Paris is outside the US");
    const app = express().use(express.json()).use("/api/zip", zipPlaceRoutes());
    const server = app.listen(0); const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
        assert.equal((await (await fetch(`${base}/api/zip/76133`)).json()).city, "Fort Worth");
        assert.equal((await fetch(`${base}/api/zip/7613`)).status, 400);
        const near = await fetch(`${base}/api/zip/nearest`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lat: 32.65, lon: -97.37 }) });
        assert.equal((await near.json()).zip, "76133");
        assert.equal((await fetch(`${base}/api/zip/nearest`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 400);
    } finally { server.close(); }
});
