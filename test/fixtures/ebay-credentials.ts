import type { TestContext } from "node:test";
import { randomUUID } from "node:crypto";

// API transport is mocked by each caller. Valid configuration is explicit so
// transport tests exercise requests, while missing-key tests remain meaningful.
export function offlineEbayCredentials(t: TestContext): void {
    for (const name of ["EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET"]) {
        const previous = process.env[name];
        process.env[name] = `offline-fixture-only-${randomUUID()}`;
        t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
    }
}

export function offlineBrowseLimits() {
    const reset = new Date(Date.now() + 3600000).toISOString();
    return Response.json({ rateLimits: [{ apiName: "Browse", resources: ["buy.browse", "buy.browse.item.bulk"].map(name => ({
        name, rates: [{ timeWindow: 86400, limit: 5000, count: 0, remaining: 5000, reset }],
    })) }] });
}
