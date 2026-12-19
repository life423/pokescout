import "../fixtures/isolated-data.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import { ROOT } from "../../server/lib/paths.ts";

test("separate processes cannot claim the same sign-in nonce or lose concurrent sessions", async t => {
    const directory = await fs.mkdtemp(path.join(isolatedDataDir, "session-processes-"));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const source = `import path from "node:path";
        const { createSessionStore } = await import("./server/accounts/sessions.ts");
        const store = createSessionStore(path.join(process.env.POKEMON_FLIPPER_DATA_DIR, "sessions.json"));
        await new Promise(resolve => setTimeout(resolve, Math.max(0, Number(process.env.SESSION_START) - Date.now())));
        const claimed = await store.claimNonce("same-nonce-for-every-process", Date.now() + 60000);
        const token = await store.start(process.env.SESSION_ACCOUNT);
        console.log(JSON.stringify({ claimed, token }));`;
    const start = String(Date.now() + 5_000);
    const children = await Promise.all(["one", "two", "three"].map(account => promisify(execFile)(process.execPath,
        ["--import", "tsx", "--input-type=module", "--eval", source], { cwd: ROOT,
            env: { ...process.env, POKEMON_FLIPPER_DATA_DIR: directory, POKEMON_FLIPPER_STORAGE: "file", SESSION_START: start, SESSION_ACCOUNT: account } })));
    const results = children.map(child => JSON.parse(child.stdout.trim()) as { claimed: boolean; token: string });
    assert.equal(results.filter(result => result.claimed).length, 1);
    const { createSessionStore } = await import("../../server/accounts/sessions.ts");
    const store = createSessionStore(path.join(directory, "sessions.json"));
    assert.deepEqual(await Promise.all(results.map(result => store.accountId(result.token))), ["one", "two", "three"]);
});
