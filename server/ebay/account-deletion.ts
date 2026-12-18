import express, { type ErrorRequestHandler } from "express";
import { deletionHandler, deletionPath, type DeletionOptions } from "./deletion-handler.ts";
export { deletionPath } from "./deletion-handler.ts";

export function deletionReceiver(options: DeletionOptions) {
    const handler = deletionHandler(options);
    const app = express();
    app.disable("x-powered-by");
    app.enable("strict routing");
    app.enable("case sensitive routing");
    app.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
    app.get(deletionPath, (req, res) => {
        const result = handler.challenge(req.query.challenge_code);
        return result ? res.json(result) : res.sendStatus(400);
    });
    app.post(deletionPath, express.raw({ type: "application/json", limit: "32kb", inflate: false }), async (req, res) => {
        res.sendStatus(await handler.receive(req.body, req.get("X-EBAY-SIGNATURE")));
    });
    app.use((_req, res) => { res.sendStatus(404); });
    const unavailable: ErrorRequestHandler = (error, _req, res, _next) => {
        const status = [400, 413, 415].includes(error?.status) ? error.status : 503;
        res.sendStatus(status);
    };
    app.use(unavailable);
    return app;
}
