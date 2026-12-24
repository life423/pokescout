import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { nearestZip, zipPlace, zipPlaceRoutes } from "../../server/ebay/zip-places.ts";

test("ZIP lookups name the town and pick the nearest ZIP from our own list", async () => {
    assert.deepEqual(zipPlace("10001"), { zip: "10001", city: "New York", state: "NY" });
    assert.equal(zipPlace("00000"), null);
    assert.equal(nearestZip(40.748, -73.997)?.zip, "10001");
    assert.equal(nearestZip(48.85, 2.35), null, "Paris is outside the US");
    const app = express().use(express.json()).use("/api/zip", zipPlaceRoutes());
    const server = app.listen(0); const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
        assert.equal((await (await fetch(`${base}/api/zip/10001`)).json()).city, "New York");
        assert.equal((await fetch(`${base}/api/zip/1000`)).status, 400);
        const near = await fetch(`${base}/api/zip/nearest`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ lat: 40.748, lon: -73.997 }) });
        assert.equal((await near.json()).zip, "10001");
        assert.equal((await fetch(`${base}/api/zip/nearest`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 400);
    } finally { server.close(); }
});
