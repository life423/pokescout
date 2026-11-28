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
let child, restartRequested = false, stopping = false, timer;

function start() {
    restartRequested = false;
    child = spawn(process.execPath, ["--import", "tsx", path.join(root, "server", "app.ts")],
        { cwd: root, env, stdio: ["inherit", "inherit", "inherit", "ipc"] });
    child.on("exit", code => {
        if (stopping) process.exit(code ?? 0);
        if (restartRequested) { console.log("Restarting with the updated server code..."); start(); }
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
