import "../fixtures/isolated-data.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

test("standalone loopback receiver gets a trusted key and cleans its shared store without the UI running", { timeout: 90000 }, async t => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "pokescout-service-"));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const mock = path.join(dir, "mock-ebay.mjs");
    await fs.writeFile(mock, `
        globalThis.fetch = async (url, options) => {
            if (url === "https://api.ebay.com/identity/v1/oauth2/token" && options.method === "POST")
                return Response.json({access_token:"test-only",expires_in:7200});
            if (url === "https://api.ebay.com/commerce/notification/v1/public_key/test-key" &&
                options.headers.Authorization === "Bearer test-only" && options.redirect === "error")
                return Response.json({key:${JSON.stringify(publicKey.export({format:"pem",type:"spki"}))},algorithm:"ECDSA",digest:"SHA256"});
            throw Error("Unexpected network request");
        };
    `);
    const token = randomBytes(32).toString("hex");
    const child = spawn(process.execPath, ["--import", "tsx", "--import", pathToFileURL(mock).href, "scripts/ebay-deletions.ts"], {
        env: { ...process.env, DOTENV_CONFIG_PATH: path.join(dir, ".env"), POKEMON_FLIPPER_DATA_DIR: dir,
            POKEMON_FLIPPER_STORAGE: "file", EBAY_CLIENT_ID: "fixture", EBAY_CLIENT_SECRET: "fixture",
            EBAY_DELETION_PORT: "0", EBAY_DELETION_ENDPOINT: "https://example.org/ebay/account-deletion",
            EBAY_DELETION_VERIFICATION_TOKEN: token },
        stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    let logs = "";
    child.stdout!.on("data", data => logs += data);
    child.stderr!.on("data", data => logs += data);
    t.after(() => { if (child.exitCode === null && !child.signalCode) child.kill(); });
    async function until(operation: string, check: () => Promise<boolean>) {
        while (!t.signal.aborted) {
            assert.ok(child.exitCode === null && !child.signalCode, `Receiver exited during ${operation}`);
            if (await check()) return;
            await wait(150, undefined, { signal: t.signal });
        }
        t.signal.throwIfAborted();
    }
    // The receiver owns its socket continuously from bind through cleanup.
    // No port reservation gap, startup polling or dependence on log wording.
    const [{ port }] = await Promise.race([
        once(child, "message", { signal: t.signal }),
        once(child, "exit", { signal: t.signal }).then(() => { throw new Error("Receiver exited before listening"); }),
    ]);
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
    const url = "http://127.0.0.1:" + port + "/ebay/account-deletion";
    const challenge = await fetch(url + "?challenge_code=demo", { signal: t.signal });
    assert.equal(challenge.status, 200);
    assert.match((await challenge.json()).challengeResponse, /^[a-f0-9]{64}$/);
    const file = path.join(dir, "price-cache", "a".repeat(40) + ".json");
    // The standalone receiver may start before the first app cache write.
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, JSON.stringify({ savedAt: new Date().toISOString(), data: { seller: { username: "private-fixture" }, grade: 8 } }));
    const body = JSON.stringify({ metadata: { topic: "MARKETPLACE_ACCOUNT_DELETION", schemaVersion: "1.0" },
        notification: { notificationId: "event-fixture", data: { username: "private-fixture" } } });
    const signature = Buffer.from(JSON.stringify({ alg: "ecdsa", digest: "SHA256", kid: "test-key",
        signature: sign("sha256", Buffer.from(body), privateKey).toString("base64") })).toString("base64");
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-EBAY-SIGNATURE": signature }, body });
    assert.equal(response.status, 202);
    await until("seller cleanup", async () => JSON.parse(await fs.readFile(file, "utf8")).data.seller === null);
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")).data, { seller: null, grade: 8 });
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    await exited;
    assert.ok(!logs.includes(token) && !logs.includes("private-fixture") && !logs.includes(signature));
});
