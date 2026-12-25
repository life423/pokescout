import { setPriority } from "node:os";
import { readCentering } from "./centering-read.ts";

// Started by centering.ts. The server's own work always goes first.
try { setPriority(10); } catch { /* Some hosts don't allow it. */ }

// One photo at a time, to keep the memory of a single one.
let line = Promise.resolve();
process.on("message", ({ id, photo, picture }) => {
    line = line.then(() => readCentering(photo, picture)).then(
        value => process.send({ id, value }),
        error => process.send({ id, error: error instanceof Error ? error.message : String(error) }));
});
process.on("disconnect", () => process.exit());
