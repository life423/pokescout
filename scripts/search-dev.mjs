// Development search workspace with automatic updates.
// Browser code (client/) hot-reloads instantly through Vite. Server code
// (server/, shared/) restarts the server, but only after the current search
// goes quiet, so in-flight AI reviews finish and are saved first.
import { spawn } from "node:child_process";
import { watch } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const env = { ...process.env, POKEMON_FLIPPER_SEARCH_ONLY: "1", PORT: process.env.PORT ?? "3019", NODE_ENV: "development" };
// npm run search:replay [-- pipeline] [-- --ai=live]: replay recorded searches with no eBay calls.
const replay = process.argv.find(arg => arg.startsWith("--replay"));
if (replay) {
    const mode = process.argv.includes("pipeline") ? "pipeline" : replay.split("=")[1] || "events";
    env.POKESCOUT_REPLAY = mode;
    if (process.argv.includes("--ai=live")) env.POKESCOUT_REPLAY_AI = "live";
    console.log(`Replay mode: ${mode}. No eBay API calls; ${env.POKESCOUT_REPLAY_AI === "live" ? "AI runs live on saved photos" : "saved AI answers only ($0)"}.`);
}
let child, restartRequested = false, stopping = false, timer;

// A restarted server can find the port still held for a moment by the one
// that just exited, so a quick early exit is retried a few times.
function start(attempt = 0) {
    restartRequested = false;
    const startedAt = Date.now();
    child = spawn(process.execPath, ["--import", "tsx", path.join(root, "server", "app.ts")],
        { cwd: root, env, stdio: ["inherit", "inherit", "inherit", "ipc"] });
    child.on("exit", code => {
        if (stopping) process.exit(code ?? 0);
        if (restartRequested) { console.log("Restarting with the updated server code..."); start(); }
        else if (code !== 0 && Date.now() - startedAt < 15_000 && attempt < 5) {
            console.log("Port not free yet; trying again in 2 seconds...");
            child = null; setTimeout(() => { if (!child && !stopping) start(attempt + 1); }, 2_000);
        }
        else { console.error(`Server stopped (exit ${code}). Fix the error and save a file to start it again.`); child = null; }
    });
}

function changed(file) {
    if (!file || !/\.(ts|mjs|js|json)$/.test(file) || /node_modules|dist/.test(file)) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
        if (!child) { start(); return; }
        if (restartRequested) return;
        restartRequested = true;
        console.log(`Server code changed (${file}). Restarting once the current search is idle...`);
        child.send({ type: "restart-when-idle" });
    }, 300);
}

for (const folder of ["server", "shared"]) watch(path.join(root, folder), { recursive: true }, (_event, file) => changed(file));
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => {
    stopping = true;
    if (!child) process.exit(0);
    // On Windows Ctrl+C already reaches the server; elsewhere forward it.
    if (process.platform !== "win32") child.kill(signal);
});
start();
