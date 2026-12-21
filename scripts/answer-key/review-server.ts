// Opens the flagged-label review page on this machine only (127.0.0.1).
//
//   npm run answerkey:review -- [--port 3077]
//
// Then open http://127.0.0.1:3077/?batch=1. Saving writes data/answer-key/labels.json.
// Photos come from local copies; download a batch first with npm run answerkey:export.
import { argument } from "./config.ts";
import { startReviewServer } from "./review-app.ts";

const server = await startReviewServer(Number(argument("port", "3077")));
console.log(`Answer key review: ${server.url}/?batch=1  (this machine only; Ctrl+C to stop)`);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => { void server.close().then(() => process.exit(0)); });
