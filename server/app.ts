import { stopCostWorker, wakeCostWorker } from "./db/cost-reconciliation.ts";
import { flushObservations } from "./db/observations.ts";
import "dotenv/config";
import { spendingLeaseSettled, startSpendingLease } from "./lib/spending-lease.ts";
import http from "node:http";
import path from "node:path";
import express from "express";
import { CLIENT_ROOT } from "./lib/paths.ts";
import { startDeletionPolling } from "./ebay/deletion-queue.ts";
import { scheduleSellerCleanup } from "./ebay/seller-privacy.ts";
import { storageBackend } from "./storage/config.ts";
import { localApi } from "./lib/local-api.ts";
import { builtPageName, namePage } from "./lib/page-build.ts";
import { legalRoutes } from "./legal/pages.ts";
import { listenHost, localHostOnly, publicOrigin, rateLimit, securityHeaders } from "./lib/hardening.ts";
import { ownerWarnings } from "./accounts/owner.ts";
import { drainSharedWork, trackSharedWork } from "./lib/shared-work.ts";
import { assertSqlStorageReady, closeDatabase } from "./storage/index.ts";
import { startHistoryArchive } from "./db/history.ts";
import { startDatabase, stopDatabase } from "./db/index.ts";
import { catalogLibrary } from "./db/catalog-images.ts";
import { hasSavedPictures, savedPictures } from "./db/saved-card-pictures.ts";
import { reportPhotoGap } from "./search/catalog/catalog-photo-gap.ts";
import { requestDestination, shippingDestinationRoutes, withShippingDestination } from "./ebay/shipping-destination.ts";
import { zipPlaceRoutes } from "./ebay/zip-places.ts";
import { readSandboxBidding, readSniperQuote, sandboxBuyerId, sniperCapabilities, submitSandboxBid } from "./ebay/sniper.ts";
import { createSnipes } from "./snipes/index.ts";
import { createSniperScheduler } from "./sniper/scheduler.ts";
import { keepAwakeWhileArmed } from "./sniper/keep-awake.ts";
import { sniperRoutes } from "./sniper/routes.ts";
import { ebayConnectionRoutes } from "./ebay/connection-routes.ts";
import { buyerConnection } from "./ebay/buyer-connection.ts";
import { cardSearchRoutes } from "./search/routes.ts";
import { activeSearchRuns } from "./search/search-run.ts";
import { accountRoutes, defaultAccountDependencies } from "./accounts/routes.ts";
import { createSearchAccess } from "./accounts/search-access.ts";
import { adminRoutes } from "./accounts/admin.ts";
import { aiSpending } from "./ai/spending.ts";
import { createBalanceStore } from "./accounts/balance.ts";
import { createFavorites } from "./favorites.ts";
import { replayMode, replayStatus, withReplayProviders } from "./lib/dev-replay.ts";
import { findRecord } from "./history/record.ts";
import { searchPicture } from "./search/catalog/past-picture.ts";
import { copyNow } from "./search/copy-now.ts";
import { historyRoutes } from "./history/routes.ts";
import { putAway } from "./history/put-away.ts";
import { pastSearches, remember } from "./history/store.ts";
import { unfinishedSearches } from "./history/unfinished.ts";
import { replayPlanner, searchRecordings } from "./search/search-recordings.ts";
import { prepareCardSearch } from "./search/plan.ts";
import { gradeHistoryRoutes } from "./grading/saved-grades.ts";
import { photoGradeRoutes } from "./grading/routes.ts";
import { valueRoutes } from "./value/routes.ts";
import { trainingRoutes } from "./training/routes.ts";
import { createMoversRouter } from "./movers/router.ts";
import { startMoversSchedule, type MoversSchedule } from "./movers/schedule.ts";
import { auctionsRouter } from "./auctions/router.ts";
import { flipsRouter } from "./flips/router.ts";
import { startFlipWatch } from "./flips/watch.ts";
const app = express();
// Behind a hosting proxy, POKESCOUT_TRUST_PROXY (for example "1") lets req.ip be the visitor, not the proxy.
if (process.env.POKESCOUT_TRUST_PROXY) app.set("trust proxy", /^\d+$/.test(process.env.POKESCOUT_TRUST_PROXY) ? Number(process.env.POKESCOUT_TRUST_PROXY) : process.env.POKESCOUT_TRUST_PROXY);
const PORT = Number(process.env.PORT || 3017);
const SECONDARY_PORT = 3018;
const server = http.createServer(app);
const secondaryServer = PORT === 3017 ? http.createServer(app) : null;
const shutdown = new AbortController();
const isProduction = process.env.NODE_ENV === "production";
const LISTEN_HOST = listenHost();
// Liveness for the cloud's probes and the deploy check: the build it runs, nothing else.
// It answers any host, ahead of the host check, because probes address the replica directly.
app.get("/healthz", (_req, res) => { res.set("Cache-Control", "no-store").type("text").send(`ok ${process.env.POKESCOUT_VERSION ?? "dev"}`); });
// Nothing answers a name other than localhost (or the hosted public name), pages included.
app.use(localHostOnly);
app.use(securityHeaders({ contentPolicy: isProduction }));
// The built React client (npm run build).
const dist = path.join(CLIENT_ROOT, "dist");
app.use("/api", namePage(isProduction ? builtPageName(path.join(dist, "index.html")) : undefined));
app.use("/api", localApi);
// A backstop behind sign-in and the daily spend caps.
app.use("/api", rateLimit({ windowMs: 60_000, max: 600 }));
app.use("/account/google", rateLimit({ windowMs: 60_000, max: 20 }));
app.use("/api/photo-grade", rateLimit({ windowMs: 60_000, max: 20 }));
app.use("/api/value/scan", rateLimit({ windowMs: 60_000, max: 30 }));
// Development runner (npm run search:dev): restart for server code changes
// only once no API request has been active for a while, so a running search
// is never cut off mid-review. Browser-only changes reload through Vite.
let activeApiRequests = 0, lastApiActivity = Date.now();
app.use("/api", (_req, res, next) => {
    activeApiRequests++; lastApiActivity = Date.now();
    res.once("close", () => { activeApiRequests--; lastApiActivity = Date.now(); });
    next();
});
process.on("message", message => {
    if (!message || typeof message !== "object" || (message as { type?: unknown }).type !== "restart-when-idle") return;
    const idleMs = 10_000;
    const check = () => {
        if (activeApiRequests === 0 && activeSearchRuns() === 0 && Date.now() - lastApiActivity >= idleMs) void stopServer();
        else setTimeout(check, 1_000);
    };
    check();
});
app.use("/api", (_req, res, next) => {
    if (shutdown.signal.aborted) { res.status(503).json({ error: "The app is shutting down." }); return; }
    next();
});
// The owner's session gates every API route, ahead of any body parsing, so nobody else can
// even make the server read an upload. Only sign-in status, start sign-in and sign-out are open.
const balance = createBalanceStore();
const searchAccess = createSearchAccess({ balance });
const dependencies = defaultAccountDependencies();
const accounts = accountRoutes({ ...dependencies, balance });
app.use("/api", accounts.gate);
app.get("/api/catalog/photos/:id/:edition/:finish", catalogLibrary.metadata);
// Card photos for the in-person grader are larger than any other request body.
app.use("/api/photo-grade", express.json({ limit: "34mb" }));
app.use("/api/value/scan", express.json({ limit: "6mb" }));
app.use(express.json());
app.post("/api/catalog/photo-gaps", rateLimit({ windowMs: 60_000, max: 120 }), reportPhotoGap);
aiSpending.useOpeningSearches(async day => {
    const ledger = await balance.snapshot();
    return Object.entries(ledger.searches).filter(([, charge]) =>
        charge.day === day).map(([id]) => id);
});
app.use("/api/account", accounts.api);
app.use("/api/admin", accounts.requireAdmin, adminRoutes(balance, dependencies.accounts, dependencies.sessions));
// The owner's training-photo review: administrators only, and only where the training folder is (his computer).
app.use("/api/training", accounts.requireAdmin, trainingRoutes());
// Development replay (never in production): no eBay API calls, and paid
// providers answer only from saved evidence unless POKESCOUT_REPLAY_AI=live.
const replaying = replayMode() !== "off";
if (replaying) app.use("/api", (_req, _res, next) => withReplayProviders(next));
// Always answers, so the client's replay banner check never logs a 404; when off it says only that.
app.get("/api/dev/replay", async (_req, res) => {
    res.set("Cache-Control", "no-store").json(replaying
        ? { ...replayStatus(), recordings: (await searchRecordings.list()).slice(0, 20) }
        : { mode: "off" });
});
app.use("/api/shipping-destination", shippingDestinationRoutes());
app.use("/api/zip", zipPlaceRoutes());
app.use("/api", async (_req, res, next) => {
    try { await withShippingDestination(next, requestDestination(res)); }
    catch {
        res.status(503).json({ error: "Your shipping destination could not be read. Save your ZIP code in Settings.",
            code: "STORAGE_UNAVAILABLE", retryable: false, scope: "search" });
    }
});
const auctionSniper = createSniperScheduler({
    sandboxBuyerId,
    readQuote: readSniperQuote,
    submitSandbox: submitSandboxBid,
});
// A lookup, grade or search that arrives while an update is still taking over waits for it, so it doesn't fail.
app.use(["/api/photo-grade", "/api/value", "/api/auctions", "/api/card-search"], async (_req, res, next) => {
    const gone = new AbortController();
    const leave = () => gone.abort();
    res.once("close", leave);
    await spendingLeaseSettled({ signal: gone.signal });
    res.off("close", leave);
    if (!gone.signal.aborted) next();
});
app.use("/api/photo-grade", photoGradeRoutes({ balance }));
const history = pastSearches(), marks = putAway(), unfinished = unfinishedSearches(history, marks);
app.use("/api/my-grades", gradeHistoryRoutes(undefined, marks));
app.use("/api/history", historyRoutes({ picture: searchPicture, recheck: copyNow, searches: history, marks }));
app.use("/api/value", valueRoutes(undefined, history));
// Biggest movers: reads the saved daily snapshot only; the scan runs on its own schedule (MOVERS_ENABLED).
app.use("/api/movers", createMoversRouter());
let moversSchedule: MoversSchedule | null = null;
// Flip a card: administrators only, and only with FLIPS_ENABLED=true.
app.use("/api/flips", accounts.requireAdmin, flipsRouter({ shutdownSignal: shutdown.signal, history }));
app.use("/api/auctions", auctionsRouter({ access: searchAccess, shutdownSignal: shutdown.signal, ...(!replaying && { history }) }));
app.use("/api/card-search", cardSearchRoutes({ shutdownSignal: shutdown.signal, access: searchAccess,
    run: {
        finished: (searchId, data, outcome) => { void balance.owner(searchId).then(owner => Promise.all([remember(history, owner, () => findRecord(searchId, data, outcome, new Date())), unfinished.worked(owner, outcome.criteria)])).catch(() => {}); },
        failed: (searchId, criteria, reason) => { void balance.owner(searchId).then(owner => unfinished.failed(owner, criteria, reason)).catch(() => {}); },
    },
    read: (owner, name, refusal) => { void (refusal ? unfinished.failed(owner, { name }, refusal.reason, refusal.invalid) : unfinished.worked(owner, { name })).catch(() => {}); }, ...(replaying && { prepare: replayPlanner(prepareCardSearch) }) }));
// The local Sandbox buyer grant is shared by the installation. Only admins manage it.
app.delete("/api/sniper/:id", async (req, res, next) => {
    if ((await auctionSniper.list()).some(job => job.id === req.params.id && job.mode === "sandbox"))
        return accounts.requireAdmin(req, res, next);
    next();
});
app.use("/api/sniper", (req, res, next) => {
    if (req.body?.mode === "sandbox" || req.method === "GET" && req.query.mode !== "reminder")
        return accounts.requireAdmin(req, res, next);
    next();
});
app.use("/api/sniper", sniperRoutes(auctionSniper, sniperCapabilities, readSniperQuote, () => shutdown.signal));
const snipes = createSnipes({ scheduler: auctionSniper, readBidding: readSandboxBidding });
app.use("/api/snipes", accounts.requireAdmin, snipes.router);
const ebayConnection = ebayConnectionRoutes(buyerConnection, () => auctionSniper.reconcileBuyerJobs(),
    req => req.hostname === publicOrigin()?.hostname ? "h" : "l" + PORT);
app.use("/api/ebay/connection", (req, res, next) => {
    if (req.body?.environment === "sandbox" || req.query.environment === "sandbox") return accounts.requireAdmin(req, res, next);
    next();
}, ebayConnection.api);
app.get("/ebay/connection/callback", (req, res, next) => {
    if (secondaryServer && req.socket.localPort === SECONDARY_PORT) {
        res.status(404).set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }).end();
        return;
    }
    next();
});
app.use(ebayConnection.callback);
// The Terms of Service and Privacy Policy: whole pages with no app code, open to everyone.
app.use(legalRoutes());
app.use(accounts.callback);
// Anything else under /api is a mistake, not a page.
app.use("/api", (req, res) => {
    res.status(404).json({ error: "Not found" });
});

// Approved display assets only. Regular image tags cannot send the local API marker.
app.use("/catalog/images", rateLimit({ windowMs: 60_000, max: 300 }));
app.get("/catalog/images/:digest.webp", catalogLibrary.image);
app.use("/catalog/images", (_req, res) => { res.sendStatus(404); });
// Pictures kept on this computer. The hosted app has none.
if (hasSavedPictures()) {
    void savedPictures.refresh();
    app.get("/catalog/pictures/:id", rateLimit({ windowMs: 60_000, max: 300 }), savedPictures.serve);
}

const favorites = await createFavorites();
app.get("/favorites/catalog.json", (_req, res) => {
    res.set("Cache-Control", "no-cache").json(favorites.catalog());
});
app.get("/favorites/:id.png", (req, res, next) => {
    const scan = favorites.photo(req.params.id);
    if (!scan) { next(); return; } // The original 200 are regular static files.
    res.set("Cache-Control", "public, max-age=86400").type("png").send(scan);
});

const builtClient = express.static(dist, { setHeaders: (res, file) => { if (path.basename(file) === "index.html") res.setHeader("Cache-Control", "no-store"); } });
const builtPage: express.RequestHandler = (_req, res) => {
    res.set("Cache-Control", "no-store").sendFile(path.join(dist, "index.html"), error => {
        if (error && !res.headersSent) res.status(503).type("text").send("The app hasn't been built on this computer yet. Run npm run build.");
    });
};
if (isProduction) {
    app.use(builtClient);
    // A script or stylesheet from an older version is missing, not the home page.
    app.use("/assets", (_req, res) => { res.sendStatus(404); });
    app.get(/.*/, builtPage);
} else {
    // The React client, served by Vite inside this server, with hot
    // reload on the same port.
    const { createServer } = await import("vite");

    const vite = await createServer({
        configFile: path.join(CLIENT_ROOT, "vite.config.js"),
        // Load the config with Node itself. Vite otherwise bundles it to a
        // temporary file and deletes it, and node --watch restarts the
        // server every time that happens.
        configLoader: "native",
        // Keep the server log on screen.
        clearScreen: false,
        server: { middlewareMode: true, hmr: { server, ...(secondaryServer ? { clientPort: PORT } : {}) } },
        appType: "spa",
    });

    app.use(vite.middlewares);
}

/** How long a stopping app waits for open requests. Azure ends the container about 30 seconds after asking it to stop. */
const ANSWERS_WAIT_MS = 15_000;
async function stopServer() {
    if (shutdown.signal.aborted) return;
    shutdown.abort();
    stopCostWorker();
    auctionSniper.stop();
    snipes.stop();
    moversSchedule?.stop();
    server.close();
    if (secondaryServer?.listening) secondaryServer.close();
    // Hand back the day's spare AI money now and again below: Azure may end the container before the waits finish.
    // Only money no call has set aside goes back; a call still on its way keeps its hold until its receipt arrives.
    const handBack = () => aiSpending.returnUnused().catch(() => {});
    void handBack();
    // Answers already being worked out are finished and sent first: a value lookup spends much of its time outside shared work.
    const answersBy = Date.now() + ANSWERS_WAIT_MS;
    while (activeApiRequests > 0 && Date.now() < answersBy) await new Promise(resolve => setTimeout(resolve, 100));
    void handBack();
    const timeoutMs = 120_000;
    const { complete, pending } = await drainSharedWork({ timeoutMs });
    if (!complete) {
        console.error(`Shutdown timed out with ${pending} unfinished operations. Unresolved provider claims were retained.`);
        // Unfinished calls keep their holds; only spare money goes back.
        await Promise.race([handBack(), new Promise<void>(resolve => setTimeout(resolve, 5_000).unref())]);
    }
    server.closeAllConnections();
    secondaryServer?.closeAllConnections();
    if (complete) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            await Promise.race([Promise.all([closeDatabase(), Promise.all([flushObservations(), aiSpending.returnUnused()]).then(stopDatabase)]), new Promise<void>(resolve => { timer = setTimeout(resolve, 5_000); })]);
        } catch { console.error("Saved evidence storage did not close cleanly."); }
        finally { clearTimeout(timer); }
    }
    process.exit(complete ? 0 : 1);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => { void stopServer(); });
}

server.on("error", (error) => {
    console.error(`Couldn't start on port ${PORT}: ${error.message}. Use the existing app instance or choose another PORT; no other process was stopped.`);
    process.exit(1);
});

// This is a local app with paid API access, so it never listens on the LAN (listenHost).
try { await assertSqlStorageReady(); }
catch (error) {
    console.error("Saved evidence storage could not be initialized.");
    process.exit(1);
}
startSpendingLease();
for (const warning of ownerWarnings()) console.warn(warning);
server.listen(PORT, LISTEN_HOST, () => {
    if (storageBackend() === "file") {
        // The scan takes the whole processor of a small server, so it steps aside for lookups and grades too, not only searches.
        scheduleSellerCleanup(shutdown.signal, () => activeSearchRuns() > 0 || activeApiRequests > 0, Boolean(process.env.CONTAINER_APP_NAME));
        void startDeletionPolling(shutdown.signal).catch(() => console.error("Check the local eBay deletion queue configuration."));
    }
    const address = server.address();
    console.log(`Server listening on http://localhost:${typeof address === "object" && address ? address.port : PORT}`);
    if (replaying) console.log(`Replay mode (${replayStatus().mode}, ${replayStatus().ai} AI): no eBay API calls will be made.`);
    if (!process.env.CI && !process.env.NODE_TEST_CONTEXT && !replaying) favorites.start(shutdown.signal);
    if (secondaryServer && !shutdown.signal.aborted) {
        secondaryServer.on("error", error => {
            console.error(`Secondary app port ${SECONDARY_PORT} unavailable: ${error.message}. The app remains available on port ${PORT}.`);
        });
        secondaryServer.listen(SECONDARY_PORT, "127.0.0.1", () => console.log(`Same app available on http://localhost:${SECONDARY_PORT}`));
    }
    void trackSharedWork(auctionSniper.start()).catch(() => console.error("Auction sniper could not start. Inspect its saved queue."));
    // Pokescout's own database (new data only) connects in the background; unset, nothing changes.
    void startDatabase(shutdown.signal).then(ready => {
        if (ready && !replaying && !shutdown.signal.aborted) { wakeCostWorker(); startHistoryArchive(shutdown.signal); }
        return ready && catalogLibrary.refresh();
    });
    snipes.start();
    keepAwakeWhileArmed({ origin: publicOrigin(), list: () => auctionSniper.list(), signal: shutdown.signal });
    // A no-op unless MOVERS_ENABLED=true, and never in tests or replay.
    if (!process.env.NODE_TEST_CONTEXT && !replaying) moversSchedule = startMoversSchedule();
    if (!process.env.NODE_TEST_CONTEXT && !replaying) startFlipWatch(shutdown.signal);
});
