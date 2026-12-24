import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";
import { createAccountStore } from "../../server/accounts/users.ts";
import { createSessionStore } from "../../server/accounts/sessions.ts";
import { accountRoutes } from "../../server/accounts/routes.ts";
import { adminRoutes } from "../../server/accounts/admin.ts";
import { createBalanceStore } from "../../server/accounts/balance.ts";
import { createAiSpendingGuard, estimateRequestUsd } from "../../server/ai/spending.ts";
import { isAdmin, isUnlimited } from "../../server/accounts/unlimited.ts";
import { exemptFromDailyBudget } from "../../server/accounts/provider-budget.ts";
import { dailyAiLimit, withSpendingIdentity } from "../../server/accounts/provider-budget.ts";
import { localApi } from "../../server/lib/local-api.ts";

test("daily spending is shared across sessions and processes, survives restart, and resets at midnight Central", async t => {
    const directory = path.join(isolatedDataDir, randomUUID());
    let at = Date.parse("2026-12-02T05:59Z");
    const open = () => createAiSpendingGuard({ directory, now: () => at });
    const a = open(), b = open();
    const previous = process.env.POKESCOUT_DAILY_AI_USD;
    process.env.POKESCOUT_DAILY_AI_USD = "3";
    t.after(() => {
        if (previous === undefined) delete process.env.POKESCOUT_DAILY_AI_USD;
        else process.env.POKESCOUT_DAILY_AI_USD = previous;
    });
    const prior = process.env.POKESCOUT_SPENDING_EXEMPT_EMAILS;
    process.env.POKESCOUT_SPENDING_EXEMPT_EMAILS = "first-owner,second-owner";
    t.after(() => {
        if (prior === undefined) delete process.env.POKESCOUT_SPENDING_EXEMPT_EMAILS;
        else process.env.POKESCOUT_SPENDING_EXEMPT_EMAILS = prior;
    });
    await a.configure({ paused: false, perSearchCapUsd: null });
    const body = { model: "gpt-5.4-mini", max_output_tokens: 400000 };
    const reserve = (guard: typeof a, identity?: string) =>
        withSpendingIdentity(identity, () => guard.reserve(body, { searchId: randomUUID() }));
    const pair = await Promise.allSettled([reserve(a, "tester"), reserve(b, "other")]);
    const held = pair.find(result => result.status === "fulfilled");
    assert.ok(held?.status === "fulfilled");
    assert.equal(pair.filter(result => result.status === "rejected" && result.reason.code === "AI_BUDGET").length, 1);
    const reopened = open();
    await assert.rejects(reserve(reopened), { code: "AI_BUDGET" });
    for (const owner of ["FIRST-OWNER", "second-owner"]) await assert.rejects(reserve(reopened, owner), { code: "AI_BUDGET" });
    assert.equal((await reopened.sharedDailyBudget()).committedUsd, estimateRequestUsd(body));
    await reopened.settle(held.value, { usage: { input_tokens: 0, output_tokens: 100000 } });
    assert.equal((await reopened.sharedDailyBudget()).committedUsd, 0.45);
    const late = await reserve(a);
    at += 60000;
    await reserve(b);
    await a.settle(late, null);
    assert.equal((await b.sharedDailyBudget()).committedUsd, estimateRequestUsd(body));
});

test("the daily AI limit stays conservative for older or invalid configurations", () => {
    const usual = Date.parse("2026-12-22T18:00:00Z");
    assert.equal(dailyAiLimit({}, usual), 30);
    assert.equal(dailyAiLimit({ POKESCOUT_DAILY_AI_USD: "1000" }, usual), 30);
    assert.equal(dailyAiLimit({ POKESCOUT_FREE_DAILY_USD: "25" }, usual), 3);
    assert.equal(dailyAiLimit({ POKESCOUT_FREE_DAILY_USD: "1" }, usual), 1);
    assert.equal(dailyAiLimit({ POKESCOUT_DAILY_AI_USD: "2", POKESCOUT_FREE_DAILY_USD: "25" }, usual), 2);
    for (const input of ["broken", "-1", "", "0", "Infinity"])
        assert.equal(dailyAiLimit({ POKESCOUT_DAILY_AI_USD: input }, usual), 0);
});

test("a raised day ends by itself at midnight Central and never lifts a tighter setting", () => {
    const during = Date.parse("2026-12-24T05:59:00Z"), after = Date.parse("2026-12-24T06:00:00Z"), before = Date.parse("2026-12-23T05:59:00Z");
    for (const env of [{}, { POKESCOUT_DAILY_AI_USD: "30" }, { POKESCOUT_DAILY_AI_USD: "1000" }])
        assert.deepEqual([before, during, after].map(at => dailyAiLimit(env, at)), [30, 80, 30]);
    assert.equal(dailyAiLimit({ POKESCOUT_DAILY_AI_USD: "0" }, during), 0);
    assert.equal(dailyAiLimit({ POKESCOUT_DAILY_AI_USD: "5" }, during), 5);
    assert.equal(dailyAiLimit({ POKESCOUT_DAILY_AI_USD: "broken" }, during), 0);
    assert.equal(dailyAiLimit({ POKESCOUT_FREE_DAILY_USD: "25" }, during), 3);
});

test("free and repeat searches use the same daily limit as reported in Admin", async t => {
    const ids = [randomUUID(), randomUUID()];
    const guard = createAiSpendingGuard({ directory: path.join(isolatedDataDir, randomUUID()) });
    const body = { model: "gpt-5.4-mini", max_output_tokens: 1000 };
    const balance = createBalanceStore(path.join(isolatedDataDir, randomUUID()));
    assert.equal(await balance.charge("member", ids[0], "card"), "free");
    assert.equal(await balance.charge("member", ids[1], "card"), "repeat");
    const oldLimit = process.env.POKESCOUT_DAILY_AI_USD;
    process.env.POKESCOUT_DAILY_AI_USD = String(estimateRequestUsd(body));
    t.after(() => {
        if (oldLimit === undefined) delete process.env.POKESCOUT_DAILY_AI_USD;
        else process.env.POKESCOUT_DAILY_AI_USD = oldLimit;
    });
    assert.equal((await guard.sharedDailyBudget()).limitUsd, estimateRequestUsd(body));
    await guard.configure({ paused: false, perSearchCapUsd: null });
    const results = await Promise.allSettled(ids.map(searchId => guard.reserve(body, { searchId })));
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    assert.ok(results.some(r => r.status === "rejected" && r.reason.code === "AI_BUDGET"));
});

test("admin session required; grant retry repairs audit without double credit", async t => {
    const dir = await fs.mkdtemp(path.join(isolatedDataDir, "admin-"));
    const accounts = createAccountStore(path.join(dir, "accounts.json"));
    const sessions = createSessionStore(path.join(dir, "sessions.json"));
    const balance = createBalanceStore(path.join(dir, "balance.json"));
    const identify = (email: string) => accounts.signIn({ email, subject: randomUUID(), name: null });
    const owner = await identify("owner@example.invalid"), member = await identify("member@example.invalid");
    const prior = process.env.POKESCOUT_ADMIN_EMAILS;
    process.env.POKESCOUT_ADMIN_EMAILS = owner.email.toUpperCase();
    t.after(() => { if (prior === undefined) delete process.env.POKESCOUT_ADMIN_EMAILS; else process.env.POKESCOUT_ADMIN_EMAILS = prior; });
    // Any signed-in account passes the owner check here, so the admin rule is tested on its own.
    const auth = accountRoutes({ accounts, sessions, settings: () => null, owner: () => true,
        exchange: async () => "", now: Date.now });
    const audit = path.join(dir, "audit.json");
    const server = express().use("/api", localApi, express.json())
        .use("/api/account", auth.api).use("/api/admin", auth.requireAdmin, adminRoutes(balance, accounts, sessions, async () => ({ settledUsd: 0.25, heldUsd: 0.1 }), audit)).listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin`;
    const operation = randomUUID();
    const grant = (token: string, n = 3) => fetch(base + "/accounts/" + member.id + "/grant", { method: "POST",
        headers: { "Content-Type": "application/json", "X-Pokemon-Flipper": "1", Cookie: "ps_session=" + token,
            "Idempotency-Key": operation }, body: JSON.stringify({ searches: n }) });
    const memberToken = await sessions.start(member.id), ownerToken = await sessions.start(owner.id);
    // Flip a card is offered to administrators only, and only once it's switched on.
    const flips = async (token: string) => (await (await fetch(base.replace("/admin", "/account"), { headers: { "X-Pokemon-Flipper": "1", Cookie: "ps_session=" + token } })).json() as { flips?: boolean }).flips;
    assert.equal(await flips(ownerToken), undefined);
    process.env.FLIPS_ENABLED = "true";
    t.after(() => { delete process.env.FLIPS_ENABLED; });
    assert.deepEqual([await flips(ownerToken), await flips(memberToken)], [true, undefined]);
    assert.equal((await grant("")).status, 401);
    assert.equal((await grant(memberToken)).status, 403);
    await fs.mkdir(audit);
    assert.equal((await grant(ownerToken)).status, 503);
    await fs.rmdir(audit);
    assert.equal((await grant(ownerToken)).status, 200);
    assert.equal((await grant(ownerToken, 4)).status, 409);
    assert.equal((await balance.status(member.id)).paid, 3);
    assert.equal(Object.keys(JSON.parse(await fs.readFile(audit, "utf8"))).length, 1);
    const route = (suffix: string, token: string, body?: object, header = true) => fetch(base + suffix, {
        method: body ? "POST" : "GET", headers: { ...(header && { "X-Pokemon-Flipper": "1" }),
            Cookie: "ps_session=" + token, "Content-Type": "application/json", "Idempotency-Key": randomUUID() },
        body: body && JSON.stringify(body)
    });
    const target = "/accounts/" + member.id;
    for (const [url, body] of [["/accounts"], ["/summary"], ["/log"], [target + "/searches"],
        [target + "/grant", { searches: 1 }], [target + "/revoke", { searches: 1 }],
        [target + "/unlimited", { unlimited: true }], [target + "/block", { blocked: true }]] as const) {
        assert.equal((await route(url, "", body)).status, 401);
        assert.equal((await route(url, memberToken, body)).status, 403);
        assert.equal((await route(url, ownerToken, body, false)).status, 403);
    }
    assert.equal(await balance.charge(member.id, "one", "first"), "free");
    assert.equal(await balance.charge(member.id, "two", "second"), "paid");
    assert.equal((await (await route(target + "/revoke", ownerToken, { searches: 500 })).json()).paid, 0);
    assert.equal(await balance.charge(owner.id, "three", "third", { unlimited: true }), "unlimited");
    assert.equal((await (await route("/summary", ownerToken)).json()).settledUsd.paid, 0.25);
    const { freeSearches, paidSearches, unlimitedSearches } = await (await route("/summary", ownerToken)).json();
    assert.deepEqual([freeSearches, paidSearches, unlimitedSearches], [1, 1, 1]);
    assert.equal((await (await route(target + "/searches", ownerToken)).json()).length, 2);
    for (const unlimited of [true, false]) {
        assert.equal((await route(target + "/unlimited", ownerToken, { unlimited })).status, 200);
        const rows = await (await route("/accounts?query=" + encodeURIComponent(member.email), ownerToken)).json();
        assert.equal(rows.length, 1);
        assert.equal(rows[0].unlimited, unlimited);
    }
    assert.equal((await route(target + "/block", ownerToken, { blocked: true, extra: true })).status, 400);
    assert.equal((await route("/accounts/" + randomUUID() + "/block", ownerToken, { blocked: false })).status, 404);
    assert.equal((await route("/accounts/" + owner.id + "/block", ownerToken, { blocked: true })).status, 409);
    for (const blocked of [true, false]) {
        assert.equal((await route(target + "/block", ownerToken, { blocked })).status, 200);
        assert.equal((await route("/summary", memberToken)).status, 401);
    }
    assert.equal((await (await route("/log", ownerToken)).json()).length, 6);
    assert.equal(Object.keys(JSON.parse(await fs.readFile(audit, "utf8"))).length, 6);
});

test("blocked sign-in leaves the last successful sign-in intact", async () => {
    const file = path.join(isolatedDataDir, randomUUID());
    const original = "2026-01-01T00:00:00.000Z";
    const account = { id: randomUUID(), googleSubject: "subject", name: null, email: "blocked@example.invalid",
        lastSignInAt: original, createdAt: original, status: "blocked" };
    await fs.writeFile(file, JSON.stringify({ version: 1, accounts: { [account.id]: account } }));
    const saved = await createAccountStore(file).signIn({ subject: account.googleSubject, name: null, email: account.email });
    assert.equal(saved.status, "blocked");
    assert.equal(saved.lastSignInAt, original);
});

test("administrators keep unlimited credits but share the AI budget", t => {
    const prior = process.env.POKESCOUT_ADMIN_EMAILS;
    process.env.POKESCOUT_ADMIN_EMAILS = " Owner@Example.com ,staff@example.com";
    t.after(() => { if (prior === undefined) delete process.env.POKESCOUT_ADMIN_EMAILS; else process.env.POKESCOUT_ADMIN_EMAILS = prior; });
    for (const email of ["owner@example.com", "STAFF@example.com"]) {
        assert.equal(isAdmin(email), true);
        assert.equal(isUnlimited(email), true);
        assert.equal(exemptFromDailyBudget(email), false);
    }
    assert.equal(isAdmin("collector@example.com"), false);
    assert.equal(isUnlimited("collector@example.com"), false, "everyone else keeps the normal limits");
    assert.equal(exemptFromDailyBudget("collector@example.com"), false);
});
